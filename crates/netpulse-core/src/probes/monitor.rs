//! 多目标并行监控探针
//!
//! 并发对最多 24 个关键节点执行单次 Ping / TCPing 探测（均基于单调时钟测时），
//! 方便用户一眼定位故障层（局域网网关 vs 运营商 DNS vs 目标机房）。

use crate::clock::unix_timestamp_ms;
use crate::probes::{ping, resolve_target_ip, tcping, SampleStatus};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::task::JoinSet;

const MAX_MONITOR_TARGETS: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorTarget {
    pub id: String,
    pub label: String,
    /// `"ping"` 或 `"tcping"`
    pub kind: String,
    pub host: String,
    pub port: Option<u16>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_timeout_ms() -> u64 {
    2000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorTargetResult {
    pub id: String,
    pub label: String,
    pub host: String,
    pub port: Option<u16>,
    pub kind: String,
    pub status: SampleStatus,
    pub rtt_ms: Option<f64>,
    pub resolved_ip: Option<String>,
    pub error: Option<String>,
    pub timestamp_ms: i64,
}

/// 并发探测一批监控目标（最多 24 个）
pub async fn probe_monitor_batch(targets: Vec<MonitorTarget>) -> Vec<MonitorTargetResult> {
    let mut set = JoinSet::new();

    for target in targets.into_iter().take(MAX_MONITOR_TARGETS) {
        set.spawn(async move {
            let timeout = Duration::from_millis(target.timeout_ms.clamp(200, 10_000));
            let port = target.port.unwrap_or(443);
            let ts = unix_timestamp_ms();

            let ip = match resolve_target_ip(&target.host, port).await {
                Ok(addr) => addr,
                Err(e) => {
                    return MonitorTargetResult {
                        id: target.id,
                        label: target.label,
                        host: target.host,
                        port: target.port,
                        kind: target.kind,
                        status: SampleStatus::Error,
                        rtt_ms: None,
                        resolved_ip: None,
                        error: Some(e.to_string()),
                        timestamp_ms: ts,
                    };
                }
            };

            let sample = if target.kind.eq_ignore_ascii_case("tcping") {
                tcping::probe_once(1, ip, port, timeout).await
            } else {
                ping::probe_once(1, ip, 32, timeout).await
            };

            MonitorTargetResult {
                id: target.id,
                label: target.label,
                host: target.host,
                port: target.port,
                kind: target.kind,
                status: sample.status,
                rtt_ms: sample.rtt_ms,
                resolved_ip: Some(ip.to_string()),
                error: sample.error,
                timestamp_ms: sample.timestamp_ms,
            }
        });
    }

    let mut results = Vec::new();
    while let Some(Ok(item)) = set.join_next().await {
        results.push(item);
    }
    results
}
