//! NetPulse 核心网络拨测引擎
//!
//! 严格与 UI 解耦，提供：
//! - 单调时钟测时（免疫 NTP 校时跳变）
//! - 定长环形缓冲区与 Welford O(1) 增量统计
//! - SQLite WAL 异步批量落盘（带背压保护）
//! - 跨平台 Ping / TCPing / 本机网络信息采集与并发任务调度

pub mod clock;
pub mod netinfo;
pub mod probes;
pub mod scheduler;
pub mod stats;
pub mod storage;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("无效参数: {0}")]
    InvalidArgument(String),

    #[error("DNS 解析失败: {0}")]
    DnsResolve(String),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("数据库错误: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("任务不存在: {0}")]
    TaskNotFound(String),

    #[error("并发数已达上限")]
    ConcurrencyLimitReached,

    #[error("平台不支持: {0}")]
    Unsupported(String),
}

pub type Result<T> = std::result::Result<T, CoreError>;
