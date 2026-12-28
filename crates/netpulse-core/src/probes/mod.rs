//! 核心协议探针模块（Ping / TCPing / 后续扩展 MTR、DNS、HTTP）

pub mod dns;
pub mod http;
pub mod monitor;
pub mod mtr;
pub mod ping;
pub mod tcping;

use crate::stats::OnlineStats;
use crate::{CoreError, Result};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use tokio::net::lookup_host;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProbeKind {
    Ping,
    Tcping,
    Mtr,
}

impl ProbeKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProbeKind::Ping => "ping",
            ProbeKind::Tcping => "tcping",
            ProbeKind::Mtr => "mtr",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SampleStatus {
    Success,
    Refused,
    Timeout,
    Error,
}

impl SampleStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            SampleStatus::Success => "success",
            SampleStatus::Refused => "refused",
            SampleStatus::Timeout => "timeout",
            SampleStatus::Error => "error",
        }
    }
}

/// 单次拨测样本
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeSample {
    pub seq: u64,
    pub timestamp_ms: i64,
    pub status: SampleStatus,
    pub rtt_ms: Option<f64>,
    pub ttl: Option<u8>,
    pub target_ip: Option<String>,
    pub error: Option<String>,
}

/// 推送至 UI 的聚合快照（经节流后发送）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeSnapshot {
    pub task_id: String,
    pub kind: ProbeKind,
    pub target: String,
    pub resolved_ip: Option<String>,
    pub port: Option<u16>,
    pub running: bool,
    pub stats: OnlineStats,
    /// 最近一批新增或窗口内样本
    pub recent_samples: Vec<ProbeSample>,
    pub dropped_storage_samples: u64,
}

/// Ping 任务配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PingConfig {
    pub target: String,
    #[serde(default = "default_interval_ms")]
    pub interval_ms: u64,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_payload_bytes")]
    pub payload_bytes: usize,
    /// 为 None 时表示持续拨测（支持 24h+ 长稳运行）
    pub count: Option<u64>,
}

/// TCPing 任务配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TcpingConfig {
    pub target: String,
    pub port: u16,
    #[serde(default = "default_interval_ms")]
    pub interval_ms: u64,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    pub count: Option<u64>,
}

fn default_interval_ms() -> u64 {
    1000
}

fn default_timeout_ms() -> u64 {
    2000
}

fn default_payload_bytes() -> usize {
    56
}

/// 解析域名或 IP 字符串，优先返回 IPv4（如无则返回 IPv6）
pub async fn resolve_target_ip(target: &str, port: u16) -> Result<IpAddr> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidArgument("目标地址不能为空".to_string()));
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Ok(ip);
    }

    let addrs: Vec<SocketAddr> = lookup_host((trimmed, port))
        .await
        .map_err(|e| CoreError::DnsResolve(format!("{}: {}", trimmed, e)))?
        .collect();

    if addrs.is_empty() {
        return Err(CoreError::DnsResolve(format!("未解析到任何 IP: {}", trimmed)));
    }

    // 优先 IPv4，保证与当前 ICMPv4 探针兼容性最佳
    if let Some(v4) = addrs.iter().find(|a| a.is_ipv4()) {
        Ok(v4.ip())
    } else {
        Ok(addrs[0].ip())
    }
}
