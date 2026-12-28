//! 定长环形缓冲区（Ring Buffer）与 Welford O(1) 增量统计器
//!
//! 保证持续拨测 24 小时甚至数天时内存占用恒定，杜绝 OOM。

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

/// 定长环形缓冲区：超过容量时自动淘汰最早元素
#[derive(Debug, Clone)]
pub struct RingBuffer<T> {
    capacity: usize,
    buf: VecDeque<T>,
}

impl<T> RingBuffer<T> {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            buf: VecDeque::with_capacity(cap),
        }
    }

    /// 推入新元素，若已满则覆写最早元素
    pub fn push(&mut self, item: T) {
        if self.buf.len() == self.capacity {
            self.buf.pop_front();
        }
        self.buf.push_back(item);
    }

    pub fn len(&self) -> usize {
        self.buf.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn clear(&mut self) {
        self.buf.clear();
    }

    /// 导出当前窗口内的有序切片副本
    pub fn to_vec(&self) -> Vec<T>
    where
        T: Clone,
    {
        self.buf.iter().cloned().collect()
    }
}

/// 基于 Welford 在线算法的 O(1) 延迟统计器
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OnlineStats {
    pub sent: u64,
    pub received: u64,
    pub lost: u64,
    pub last_ms: Option<f64>,
    pub min_ms: Option<f64>,
    pub max_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub stdev_ms: Option<f64>,
    pub loss_percent: f64,
    /// Welford 内部 M2 累计值（不序列化到前端）
    #[serde(skip)]
    m2: f64,
}

impl OnlineStats {
    pub fn new() -> Self {
        Self::default()
    }

    /// 记录一次成功样本
    pub fn record_success(&mut self, rtt_ms: f64) {
        self.sent += 1;
        self.received += 1;
        self.last_ms = Some(rtt_ms);

        self.min_ms = Some(match self.min_ms {
            Some(cur) => cur.min(rtt_ms),
            None => rtt_ms,
        });
        self.max_ms = Some(match self.max_ms {
            Some(cur) => cur.max(rtt_ms),
            None => rtt_ms,
        });

        let n = self.received as f64;
        let prev_mean = self.avg_ms.unwrap_or(0.0);
        let delta = rtt_ms - prev_mean;
        let new_mean = prev_mean + delta / n;
        let delta2 = rtt_ms - new_mean;
        self.m2 += delta * delta2;

        self.avg_ms = Some(new_mean);
        self.stdev_ms = if self.received > 1 {
            Some((self.m2 / n).max(0.0).sqrt())
        } else {
            Some(0.0)
        };

        self.update_loss_percent();
    }

    /// 记录一次超时或失败样本
    pub fn record_loss(&mut self) {
        self.sent += 1;
        self.lost += 1;
        self.last_ms = None;
        self.update_loss_percent();
    }

    fn update_loss_percent(&mut self) {
        if self.sent > 0 {
            self.loss_percent = (self.lost as f64 / self.sent as f64) * 100.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_bounds_memory() {
        let mut rb = RingBuffer::new(3);
        for i in 1..=10 {
            rb.push(i);
        }
        assert_eq!(rb.len(), 3);
        assert_eq!(rb.to_vec(), vec![8, 9, 10]);
    }

    #[test]
    fn welford_online_stats_accuracy() {
        let mut stats = OnlineStats::new();
        stats.record_success(10.0);
        stats.record_success(20.0);
        stats.record_success(30.0);
        stats.record_loss();

        assert_eq!(stats.sent, 4);
        assert_eq!(stats.received, 3);
        assert_eq!(stats.lost, 1);
        assert!((stats.loss_percent - 25.0).abs() < 1e-6);
        assert!((stats.avg_ms.unwrap() - 20.0).abs() < 1e-6);
        assert!((stats.min_ms.unwrap() - 10.0).abs() < 1e-6);
        assert!((stats.max_ms.unwrap() - 30.0).abs() < 1e-6);
        // 总体标准差 sqrt(((10-20)^2 + 0 + (30-20)^2)/3) = sqrt(200/3) ≈ 8.1649658
        assert!((stats.stdev_ms.unwrap() - (200.0_f64 / 3.0).sqrt()).abs() < 1e-5);
    }
}
