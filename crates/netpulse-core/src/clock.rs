//! 单调时钟封装模块
//!
//! 所有网络 RTT（往返延迟）与建连耗时必须通过 [`MonotonicTimer`] 计算，
//! 底层使用 `std::time::Instant`（macOS 单调时钟 / Windows QPC），
//! 彻底避免系统 NTP 校时或手动修改时间引起的负延迟与毛刺。

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 单调计时器
#[derive(Debug, Clone, Copy)]
pub struct MonotonicTimer {
    start: Instant,
}

impl MonotonicTimer {
    /// 启动单调计时
    #[inline]
    pub fn start() -> Self {
        Self {
            start: Instant::now(),
        }
    }

    /// 获取已流逝时间（精确微秒级）
    #[inline]
    pub fn elapsed(&self) -> Duration {
        self.start.elapsed()
    }

    /// 获取已流逝的毫秒数（保留小数精度）
    #[inline]
    pub fn elapsed_ms(&self) -> f64 {
        self.start.elapsed().as_secs_f64() * 1000.0
    }
}

/// 仅用于前端展示与数据库归档的 UTC 毫秒时间戳，禁止用于耗时计算
#[inline]
pub fn unix_timestamp_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
