//! SQLite WAL 异步批量落盘模块
//!
//! 特性：
//! - 强制启用 `WAL` 模式 + `synchronous = NORMAL` + `auto_vacuum = INCREMENTAL`
//! - 使用有界 `mpsc` 通道与 `try_send` 实现背压保护，绝不阻塞探测主循环
//! - 后台按批次（100 条）或时间窗（1 秒）合并事务批量写入

use crate::probes::{ProbeKind, ProbeSample};
use crate::Result;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tracing::{error, info, warn};

const CHANNEL_CAPACITY: usize = 4096;
const BATCH_MAX_SIZE: usize = 100;
const FLUSH_INTERVAL_MS: u64 = 1000;

/// 会话历史摘要
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSummary {
    pub session_id: String,
    pub kind: ProbeKind,
    pub target: String,
    pub port: Option<u16>,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub sent: u64,
    pub received: u64,
    pub avg_ms: Option<f64>,
}

/// 常用拨测目标收藏项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FavoriteTarget {
    pub id: String,
    pub group_name: String,
    pub label: String,
    /// `"ping" | "tcping" | "mtr" | "http"`
    pub kind: String,
    pub target: String,
    pub port: Option<u16>,
    pub created_at_ms: i64,
}

enum WriteCommand {
    CreateSession {
        session_id: String,
        kind: ProbeKind,
        target: String,
        port: Option<u16>,
        started_at_ms: i64,
    },
    InsertSample {
        session_id: String,
        sample: ProbeSample,
    },
    FinishSession {
        session_id: String,
        ended_at_ms: i64,
        sent: u64,
        received: u64,
        avg_ms: Option<f64>,
    },
}

/// 异步持久化句柄（线程安全，可低成本 Clone）
#[derive(Clone)]
pub struct AsyncStorage {
    db_path: PathBuf,
    tx: SyncSender<WriteCommand>,
    dropped_samples: Arc<AtomicU64>,
}

impl AsyncStorage {
    /// 初始化数据库并启动独立后台写入线程（避免依赖调用方 Tokio 上下文）
    pub fn open<P: AsRef<Path>>(db_path: P, retention_days: u32) -> Result<Self> {
        let path = db_path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let conn = Self::init_connection(&path)?;
        Self::cleanup_expired(&conn, retention_days)?;
        drop(conn);

        let (tx, rx) = mpsc::sync_channel(CHANNEL_CAPACITY);
        let dropped_samples = Arc::new(AtomicU64::new(0));
        let worker_path = path.clone();

        std::thread::Builder::new()
            .name("netpulse-db-writer".to_string())
            .spawn(move || {
                Self::writer_loop(worker_path, rx);
            })?;

        Ok(Self {
            db_path: path,
            tx,
            dropped_samples,
        })
    }

    fn init_connection(path: &Path) -> Result<Connection> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA auto_vacuum = INCREMENTAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS sessions (
                session_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                target TEXT NOT NULL,
                port INTEGER,
                started_at_ms INTEGER NOT NULL,
                ended_at_ms INTEGER,
                sent INTEGER NOT NULL DEFAULT 0,
                received INTEGER NOT NULL DEFAULT 0,
                avg_ms REAL
            );

            CREATE TABLE IF NOT EXISTS samples (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                timestamp_ms INTEGER NOT NULL,
                status TEXT NOT NULL,
                rtt_ms REAL,
                ttl INTEGER,
                target_ip TEXT,
                error_msg TEXT,
                FOREIGN KEY(session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_samples_session_seq
                ON samples(session_id, seq);
            CREATE INDEX IF NOT EXISTS idx_sessions_started
                ON sessions(started_at_ms DESC);

            CREATE TABLE IF NOT EXISTS favorites (
                id TEXT PRIMARY KEY,
                group_name TEXT NOT NULL,
                label TEXT NOT NULL,
                kind TEXT NOT NULL,
                target TEXT NOT NULL,
                port INTEGER,
                created_at_ms INTEGER NOT NULL
            );
            ",
        )?;
        Ok(conn)
    }

    fn cleanup_expired(conn: &Connection, retention_days: u32) -> Result<()> {
        if retention_days == 0 {
            return Ok(());
        }
        let cutoff_ms = crate::clock::unix_timestamp_ms()
            - (retention_days as i64) * 24 * 3600 * 1000;
        let deleted = conn.execute(
            "DELETE FROM sessions WHERE started_at_ms < ?1",
            params![cutoff_ms],
        )?;
        if deleted > 0 {
            let _ = conn.execute_batch("PRAGMA incremental_vacuum(200);");
            info!("已清理 {} 条过期拨测会话", deleted);
        }
        Ok(())
    }

    pub fn create_session(
        &self,
        session_id: String,
        kind: ProbeKind,
        target: String,
        port: Option<u16>,
        started_at_ms: i64,
    ) {
        let _ = self.tx.try_send(WriteCommand::CreateSession {
            session_id,
            kind,
            target,
            port,
            started_at_ms,
        });
    }

    /// 非阻塞提交样本，若队列满则触发背压丢弃并计数，绝不阻塞发包协程
    pub fn record_sample(&self, session_id: String, sample: ProbeSample) {
        if self
            .tx
            .try_send(WriteCommand::InsertSample { session_id, sample })
            .is_err()
        {
            self.dropped_samples.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn finish_session(
        &self,
        session_id: String,
        ended_at_ms: i64,
        sent: u64,
        received: u64,
        avg_ms: Option<f64>,
    ) {
        let _ = self.tx.try_send(WriteCommand::FinishSession {
            session_id,
            ended_at_ms,
            sent,
            received,
            avg_ms,
        });
    }

    pub fn dropped_count(&self) -> u64 {
        self.dropped_samples.load(Ordering::Relaxed)
    }

    /// 查询最近会话列表
    pub fn list_recent_sessions(&self, limit: usize) -> Result<Vec<SessionSummary>> {
        let conn = Connection::open(&self.db_path)?;
        let mut stmt = conn.prepare(
            "SELECT session_id, kind, target, port, started_at_ms, ended_at_ms, sent, received, avg_ms
             FROM sessions ORDER BY started_at_ms DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let kind_str: String = row.get(1)?;
            let kind = match kind_str.as_str() {
                "tcping" => ProbeKind::Tcping,
                "mtr" => ProbeKind::Mtr,
                _ => ProbeKind::Ping,
            };
            Ok(SessionSummary {
                session_id: row.get(0)?,
                kind,
                target: row.get(2)?,
                port: row.get::<_, Option<i64>>(3)?.map(|v| v as u16),
                started_at_ms: row.get(4)?,
                ended_at_ms: row.get(5)?,
                sent: row.get::<_, i64>(6)? as u64,
                received: row.get::<_, i64>(7)? as u64,
                avg_ms: row.get(8)?,
            })
        })?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    /// 列出所有收藏目标
    pub fn list_favorites(&self) -> Result<Vec<FavoriteTarget>> {
        let conn = Connection::open(&self.db_path)?;
        let mut stmt = conn.prepare(
            "SELECT id, group_name, label, kind, target, port, created_at_ms
             FROM favorites ORDER BY group_name ASC, created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(FavoriteTarget {
                id: row.get(0)?,
                group_name: row.get(1)?,
                label: row.get(2)?,
                kind: row.get(3)?,
                target: row.get(4)?,
                port: row.get::<_, Option<i64>>(5)?.map(|v| v as u16),
                created_at_ms: row.get(6)?,
            })
        })?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    /// 新增或更新收藏目标
    pub fn upsert_favorite(&self, fav: &FavoriteTarget) -> Result<()> {
        let conn = Connection::open(&self.db_path)?;
        conn.execute(
            "INSERT OR REPLACE INTO favorites (id, group_name, label, kind, target, port, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                fav.id,
                fav.group_name,
                fav.label,
                fav.kind,
                fav.target,
                fav.port.map(|p| p as i64),
                fav.created_at_ms
            ],
        )?;
        Ok(())
    }

    /// 删除指定收藏目标
    pub fn delete_favorite(&self, id: &str) -> Result<()> {
        let conn = Connection::open(&self.db_path)?;
        conn.execute("DELETE FROM favorites WHERE id = ?1", params![id])?;
        Ok(())
    }

    fn writer_loop(path: PathBuf, rx: mpsc::Receiver<WriteCommand>) {
        let mut conn = match Self::init_connection(&path) {
            Ok(c) => c,
            Err(e) => {
                error!("SQLite 后台写入连接打开失败: {}", e);
                return;
            }
        };

        let mut batch: Vec<WriteCommand> = Vec::with_capacity(BATCH_MAX_SIZE);
        let flush_interval = Duration::from_millis(FLUSH_INTERVAL_MS);
        let mut last_flush = Instant::now();

        loop {
            let wait = flush_interval.saturating_sub(last_flush.elapsed());
            match rx.recv_timeout(wait) {
                Ok(cmd) => {
                    batch.push(cmd);
                    if batch.len() >= BATCH_MAX_SIZE || last_flush.elapsed() >= flush_interval {
                        Self::flush_batch(&mut conn, &mut batch);
                        last_flush = Instant::now();
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !batch.is_empty() {
                        Self::flush_batch(&mut conn, &mut batch);
                    }
                    last_flush = Instant::now();
                }
                Err(RecvTimeoutError::Disconnected) => {
                    if !batch.is_empty() {
                        Self::flush_batch(&mut conn, &mut batch);
                    }
                    break;
                }
            }
        }
    }

    fn flush_batch(conn: &mut Connection, batch: &mut Vec<WriteCommand>) {
        let tx = match conn.transaction() {
            Ok(t) => t,
            Err(e) => {
                warn!("开启 SQLite 批量事务失败: {}", e);
                batch.clear();
                return;
            }
        };

        for cmd in batch.drain(..) {
            match cmd {
                WriteCommand::CreateSession {
                    session_id,
                    kind,
                    target,
                    port,
                    started_at_ms,
                } => {
                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO sessions (session_id, kind, target, port, started_at_ms)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![
                            session_id,
                            kind.as_str(),
                            target,
                            port.map(|p| p as i64),
                            started_at_ms
                        ],
                    );
                }
                WriteCommand::InsertSample { session_id, sample } => {
                    let _ = tx.execute(
                        "INSERT INTO samples (session_id, seq, timestamp_ms, status, rtt_ms, ttl, target_ip, error_msg)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            session_id,
                            sample.seq as i64,
                            sample.timestamp_ms,
                            sample.status.as_str(),
                            sample.rtt_ms,
                            sample.ttl.map(|v| v as i64),
                            sample.target_ip,
                            sample.error
                        ],
                    );
                }
                WriteCommand::FinishSession {
                    session_id,
                    ended_at_ms,
                    sent,
                    received,
                    avg_ms,
                } => {
                    let _ = tx.execute(
                        "UPDATE sessions SET ended_at_ms = ?1, sent = ?2, received = ?3, avg_ms = ?4
                         WHERE session_id = ?5",
                        params![ended_at_ms, sent as i64, received as i64, avg_ms, session_id],
                    );
                }
            }
        }

        if let Err(e) = tx.commit() {
            warn!("提交 SQLite 批量事务失败: {}", e);
        }
    }
}
