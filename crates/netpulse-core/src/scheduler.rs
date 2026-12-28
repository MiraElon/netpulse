//! 拨测任务调度器（TaskManager）
//!
//! 职责：
//! - 管理并发任务生命周期与 `CancellationToken` 优雅停止
//! - 使用全局 `Semaphore` 限制最大并发 Socket 数，防止耗尽文件描述符
//! - 维护定长 `RingBuffer` + `OnlineStats`
//! - 节流（250ms）向外部回调推送 `ProbeSnapshot`，同时异步落盘至 SQLite

use crate::clock::unix_timestamp_ms;
use crate::probes::{
    mtr::{self, MtrConfig, MtrHopStat, MtrSnapshot},
    ping, resolve_target_ip, tcping, PingConfig, ProbeKind, ProbeSample, ProbeSnapshot,
    SampleStatus, TcpingConfig,
};
use crate::stats::{OnlineStats, RingBuffer};
use crate::storage::AsyncStorage;
use crate::{CoreError, Result};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const DEFAULT_RING_CAPACITY: usize = 2000;
const GLOBAL_MAX_CONCURRENT_PROBES: usize = 64;
const EMIT_THROTTLE_MS: u64 = 250;

pub type SnapshotCallback = Arc<dyn Fn(ProbeSnapshot) + Send + Sync + 'static>;
pub type MtrSnapshotCallback = Arc<dyn Fn(MtrSnapshot) + Send + Sync + 'static>;

struct RunningTask {
    cancel: CancellationToken,
}

#[derive(Clone)]
pub struct TaskManager {
    storage: AsyncStorage,
    semaphore: Arc<Semaphore>,
    tasks: Arc<Mutex<HashMap<String, RunningTask>>>,
}

impl TaskManager {
    pub fn new(storage: AsyncStorage) -> Self {
        Self {
            storage,
            semaphore: Arc::new(Semaphore::new(GLOBAL_MAX_CONCURRENT_PROBES)),
            tasks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn storage(&self) -> &AsyncStorage {
        &self.storage
    }

    /// 启动 Ping 拨测任务，返回任务 ID
    pub async fn start_ping(
        &self,
        config: PingConfig,
        on_snapshot: SnapshotCallback,
    ) -> Result<String> {
        let resolved_ip = resolve_target_ip(&config.target, 0).await?;
        let task_id = Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();

        {
            let mut guard = self.tasks.lock().await;
            guard.insert(
                task_id.clone(),
                RunningTask {
                    cancel: cancel.clone(),
                },
            );
        }

        let storage = self.storage.clone();
        let semaphore = self.semaphore.clone();
        let _ = &semaphore;
        let tasks = self.tasks.clone();
        let tid = task_id.clone();

        storage.create_session(
            tid.clone(),
            ProbeKind::Ping,
            config.target.clone(),
            None,
            unix_timestamp_ms(),
        );

        tokio::spawn(async move {
            let mut ring = RingBuffer::<ProbeSample>::new(DEFAULT_RING_CAPACITY);
            let mut stats = OnlineStats::new();
            let interval = Duration::from_millis(config.interval_ms.clamp(100, 60_000));
            let timeout = Duration::from_millis(config.timeout_ms.clamp(100, 30_000));
            let mut last_emit = Instant::now() - Duration::from_secs(1);
            let mut seq: u64 = 0;

            loop {
                if cancel.is_cancelled() {
                    break;
                }
                if let Some(max_count) = config.count {
                    if seq >= max_count {
                        break;
                    }
                }
                seq += 1;

                let permit = tokio::select! {
                    _ = cancel.cancelled() => break,
                    p = semaphore.clone().acquire_owned() => match p {
                        Ok(permit) => permit,
                        Err(_) => break,
                    }
                };

                let sample = tokio::select! {
                    _ = cancel.cancelled() => {
                        drop(permit);
                        break;
                    }
                    s = ping::probe_once(seq, resolved_ip, config.payload_bytes, timeout) => {
                        drop(permit);
                        s
                    }
                };

                apply_sample(&mut stats, &mut ring, &storage, &tid, sample);

                if last_emit.elapsed() >= Duration::from_millis(EMIT_THROTTLE_MS) {
                    last_emit = Instant::now();
                    on_snapshot(ProbeSnapshot {
                        task_id: tid.clone(),
                        kind: ProbeKind::Ping,
                        target: config.target.clone(),
                        resolved_ip: Some(resolved_ip.to_string()),
                        port: None,
                        running: true,
                        stats: stats.clone(),
                        recent_samples: ring.to_vec(),
                        dropped_storage_samples: storage.dropped_count(),
                    });
                }

                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(interval) => {}
                }
            }

            storage.finish_session(
                tid.clone(),
                unix_timestamp_ms(),
                stats.sent,
                stats.received,
                stats.avg_ms,
            );
            tasks.lock().await.remove(&tid);

            on_snapshot(ProbeSnapshot {
                task_id: tid,
                kind: ProbeKind::Ping,
                target: config.target,
                resolved_ip: Some(resolved_ip.to_string()),
                port: None,
                running: false,
                stats,
                recent_samples: ring.to_vec(),
                dropped_storage_samples: storage.dropped_count(),
            });
        });

        Ok(task_id)
    }

    /// 启动 TCPing 拨测任务，返回任务 ID
    pub async fn start_tcping(
        &self,
        config: TcpingConfig,
        on_snapshot: SnapshotCallback,
    ) -> Result<String> {
        if config.port == 0 {
            return Err(CoreError::InvalidArgument("端口号必须大于 0".to_string()));
        }
        let resolved_ip = resolve_target_ip(&config.target, config.port).await?;
        let task_id = Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();

        {
            let mut guard = self.tasks.lock().await;
            guard.insert(
                task_id.clone(),
                RunningTask {
                    cancel: cancel.clone(),
                },
            );
        }

        let storage = self.storage.clone();
        let semaphore = self.semaphore.clone();
        let _ = &semaphore;
        let tasks = self.tasks.clone();
        let tid = task_id.clone();

        storage.create_session(
            tid.clone(),
            ProbeKind::Tcping,
            config.target.clone(),
            Some(config.port),
            unix_timestamp_ms(),
        );

        tokio::spawn(async move {
            let mut ring = RingBuffer::<ProbeSample>::new(DEFAULT_RING_CAPACITY);
            let mut stats = OnlineStats::new();
            let interval = Duration::from_millis(config.interval_ms.clamp(100, 60_000));
            let timeout = Duration::from_millis(config.timeout_ms.clamp(100, 30_000));
            let mut last_emit = Instant::now() - Duration::from_secs(1);
            let mut seq: u64 = 0;

            loop {
                if cancel.is_cancelled() {
                    break;
                }
                if let Some(max_count) = config.count {
                    if seq >= max_count {
                        break;
                    }
                }
                seq += 1;

                let permit = tokio::select! {
                    _ = cancel.cancelled() => break,
                    p = semaphore.clone().acquire_owned() => match p {
                        Ok(permit) => permit,
                        Err(_) => break,
                    }
                };

                let sample = tokio::select! {
                    _ = cancel.cancelled() => {
                        drop(permit);
                        break;
                    }
                    s = tcping::probe_once(seq, resolved_ip, config.port, timeout) => {
                        drop(permit);
                        s
                    }
                };

                apply_sample(&mut stats, &mut ring, &storage, &tid, sample);

                if last_emit.elapsed() >= Duration::from_millis(EMIT_THROTTLE_MS) {
                    last_emit = Instant::now();
                    on_snapshot(ProbeSnapshot {
                        task_id: tid.clone(),
                        kind: ProbeKind::Tcping,
                        target: config.target.clone(),
                        resolved_ip: Some(resolved_ip.to_string()),
                        port: Some(config.port),
                        running: true,
                        stats: stats.clone(),
                        recent_samples: ring.to_vec(),
                        dropped_storage_samples: storage.dropped_count(),
                    });
                }

                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(interval) => {}
                }
            }

            storage.finish_session(
                tid.clone(),
                unix_timestamp_ms(),
                stats.sent,
                stats.received,
                stats.avg_ms,
            );
            tasks.lock().await.remove(&tid);

            on_snapshot(ProbeSnapshot {
                task_id: tid,
                kind: ProbeKind::Tcping,
                target: config.target,
                resolved_ip: Some(resolved_ip.to_string()),
                port: Some(config.port),
                running: false,
                stats,
                recent_samples: ring.to_vec(),
                dropped_storage_samples: storage.dropped_count(),
            });
        });

        Ok(task_id)
    }

    /// 启动 MTR 逐跳路由追踪任务
    pub async fn start_mtr(
        &self,
        config: MtrConfig,
        on_snapshot: MtrSnapshotCallback,
    ) -> Result<String> {
        let resolved_ip = resolve_target_ip(&config.target, 0).await?;
        let task_id = Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();

        {
            let mut guard = self.tasks.lock().await;
            guard.insert(
                task_id.clone(),
                RunningTask {
                    cancel: cancel.clone(),
                },
            );
        }

        let semaphore = self.semaphore.clone();
        let _ = &semaphore;
        let tasks = self.tasks.clone();
        let tid = task_id.clone();
        let max_hops = config.max_hops.clamp(1, 64);

        tokio::spawn(async move {
            let interval = Duration::from_millis(config.interval_ms.clamp(300, 30_000));
            let timeout = Duration::from_millis(config.timeout_ms.clamp(200, 10_000));

            let mut hop_stats: Vec<OnlineStats> = (0..max_hops).map(|_| OnlineStats::new()).collect();
            let mut hop_ips: Vec<Option<String>> = vec![None; max_hops as usize];
            let meta_cache: Arc<Mutex<HashMap<String, (Option<String>, Option<String>)>>> =
                Arc::new(Mutex::new(HashMap::new()));
            let mut queried_ips = std::collections::HashSet::<String>::new();
            let mut round: u64 = 0;
            let mut reached_hop: Option<u8> = None;

            loop {
                if cancel.is_cancelled() {
                    break;
                }
                if let Some(max_count) = config.count {
                    if round >= max_count {
                        break;
                    }
                }
                round += 1;

                let limit_hop = reached_hop.unwrap_or(max_hops);
                let mut round_results: Vec<mtr::HopProbeResult> = Vec::new();

                #[cfg(target_os = "macos")]
                {
                    let res = tokio::select! {
                        _ = cancel.cancelled() => break,
                        r = mtr::probe_round_macos(resolved_ip, limit_hop, timeout) => r,
                    };
                    round_results = res;
                }

                #[cfg(not(target_os = "macos"))]
                {
                    let mut set = tokio::task::JoinSet::new();
                    for ttl in 1..=limit_hop {
                        let sem = semaphore.clone();
                        let tok = cancel.clone();
                        set.spawn(async move {
                            let permit = tokio::select! {
                                _ = tok.cancelled() => return None,
                                p = sem.acquire_owned() => p.ok()?,
                            };
                            let res = mtr::probe_hop(resolved_ip, ttl, round, timeout).await;
                            drop(permit);
                            Some(res)
                        });
                    }
                    while let Some(joined) = set.join_next().await {
                        if let Ok(Some(res)) = joined {
                            round_results.push(res);
                        }
                    }
                }

                let mut round_reached: Option<u8> = None;
                for res in round_results {
                    let idx = (res.hop - 1) as usize;
                    if idx < hop_stats.len() {
                        if let Some(rtt) = res.rtt_ms {
                            hop_stats[idx].record_success(rtt);
                        } else {
                            hop_stats[idx].record_loss();
                        }
                        if let Some(ip) = res.responder_ip {
                            let ip_str = ip.to_string();
                            hop_ips[idx] = Some(ip_str.clone());
                            if queried_ips.insert(ip_str.clone()) {
                                let cache_ref = meta_cache.clone();
                                tokio::spawn(async move {
                                    let meta = mtr::lookup_ip_meta(&ip_str).await;
                                    cache_ref.lock().await.insert(ip_str, meta);
                                });
                            }
                        }
                        if res.reached_target {
                            round_reached = Some(round_reached.map_or(res.hop, |c| c.min(res.hop)));
                        }
                    }
                }

                if let Some(rh) = round_reached {
                    reached_hop = Some(rh);
                }

                let cache_snapshot = meta_cache.lock().await.clone();
                let emit_len = reached_hop.unwrap_or(limit_hop) as usize;
                let hops: Vec<MtrHopStat> = (0..emit_len)
                    .map(|i| {
                        let s = &hop_stats[i];
                        let ip_opt = hop_ips[i].clone();
                        let (asn, location) = ip_opt
                            .as_deref()
                            .and_then(|ip| cache_snapshot.get(ip).cloned())
                            .unwrap_or((None, None));
                        MtrHopStat {
                            hop: (i + 1) as u8,
                            ip: ip_opt,
                            hostname: None,
                            asn,
                            location,
                            sent: s.sent,
                            received: s.received,
                            lost: s.lost,
                            loss_percent: s.loss_percent,
                            last_ms: s.last_ms,
                            avg_ms: s.avg_ms,
                            best_ms: s.min_ms,
                            worst_ms: s.max_ms,
                            stdev_ms: s.stdev_ms,
                        }
                    })
                    .collect();

                on_snapshot(MtrSnapshot {
                    task_id: tid.clone(),
                    target: config.target.clone(),
                    resolved_ip: resolved_ip.to_string(),
                    running: true,
                    round,
                    reached_hop,
                    hops,
                });

                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(interval) => {}
                }
            }

            tasks.lock().await.remove(&tid);
            let cache_snapshot = meta_cache.lock().await.clone();
            let emit_len = reached_hop.unwrap_or(max_hops) as usize;
            let hops: Vec<MtrHopStat> = (0..emit_len)
                .map(|i| {
                    let s = &hop_stats[i];
                    let ip_opt = hop_ips[i].clone();
                    let (asn, location) = ip_opt
                        .as_deref()
                        .and_then(|ip| cache_snapshot.get(ip).cloned())
                        .unwrap_or((None, None));
                    MtrHopStat {
                        hop: (i + 1) as u8,
                        ip: ip_opt,
                        hostname: None,
                        asn,
                        location,
                        sent: s.sent,
                        received: s.received,
                        lost: s.lost,
                        loss_percent: s.loss_percent,
                        last_ms: s.last_ms,
                        avg_ms: s.avg_ms,
                        best_ms: s.min_ms,
                        worst_ms: s.max_ms,
                        stdev_ms: s.stdev_ms,
                    }
                })
                .collect();

            on_snapshot(MtrSnapshot {
                task_id: tid,
                target: config.target,
                resolved_ip: resolved_ip.to_string(),
                running: false,
                round,
                reached_hop,
                hops,
            });
        });

        Ok(task_id)
    }

    /// 优雅停止指定任务
    pub async fn stop_task(&self, task_id: &str) -> Result<()> {
        let guard = self.tasks.lock().await;
        if let Some(task) = guard.get(task_id) {
            task.cancel.cancel();
            Ok(())
        } else {
            Err(CoreError::TaskNotFound(task_id.to_string()))
        }
    }

    /// 停止所有活跃任务（应用退出时调用）
    pub async fn stop_all(&self) {
        let guard = self.tasks.lock().await;
        for task in guard.values() {
            task.cancel.cancel();
        }
    }
}

fn apply_sample(
    stats: &mut OnlineStats,
    ring: &mut RingBuffer<ProbeSample>,
    storage: &AsyncStorage,
    session_id: &str,
    sample: ProbeSample,
) {
    match sample.status {
        SampleStatus::Success => {
            if let Some(rtt) = sample.rtt_ms {
                stats.record_success(rtt);
            } else {
                stats.record_loss();
            }
        }
        SampleStatus::Refused | SampleStatus::Timeout | SampleStatus::Error => {
            stats.record_loss();
        }
    }
    storage.record_sample(session_id.to_string(), sample.clone());
    ring.push(sample);
}
