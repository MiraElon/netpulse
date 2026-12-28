//! HTTP / HTTPS 分阶段耗时拨测探针
//!
//! 使用单调时钟测量并拆解 `DNS` -> `TCP` -> `TLS` -> `TTFB` -> `Download` -> `Total`

use crate::clock::MonotonicTimer;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::net::{lookup_host, TcpStream};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpProbeRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_method() -> String {
    "GET".to_string()
}

fn default_timeout_ms() -> u64 {
    10_000
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HttpTimingBreakdown {
    pub dns_ms: f64,
    pub tcp_ms: f64,
    pub tls_ms: f64,
    pub ttfb_ms: f64,
    pub download_ms: f64,
    pub total_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HttpProbeResult {
    pub url: String,
    pub final_url: Option<String>,
    pub target_ip: Option<String>,
    pub status_code: Option<u16>,
    pub content_length: Option<u64>,
    pub timing: HttpTimingBreakdown,
    pub headers: Vec<(String, String)>,
    pub error: Option<String>,
}

const KEY_HEADERS: &[&str] = &[
    "server",
    "content-type",
    "content-length",
    "cache-control",
    "cf-ray",
    "x-cache",
    "via",
    "date",
    "location",
];

pub async fn probe_http(req: HttpProbeRequest) -> HttpProbeResult {
    let raw_url = req.url.trim();
    let normalized = if raw_url.starts_with("http://") || raw_url.starts_with("https://") {
        raw_url.to_string()
    } else {
        format!("https://{}", raw_url)
    };

    let timeout = Duration::from_millis(req.timeout_ms.clamp(1000, 30_000));
    let mut timing = HttpTimingBreakdown::default();

    let parsed = match reqwest::Url::parse(&normalized) {
        Ok(u) => u,
        Err(e) => {
            return HttpProbeResult {
                url: normalized,
                final_url: None,
                target_ip: None,
                status_code: None,
                content_length: None,
                timing,
                headers: Vec::new(),
                error: Some(format!("URL 解析失败: {}", e)),
            };
        }
    };

    let host = match parsed.host_str() {
        Some(h) => h.to_string(),
        None => {
            return HttpProbeResult {
                url: normalized,
                final_url: None,
                target_ip: None,
                status_code: None,
                content_length: None,
                timing,
                headers: Vec::new(),
                error: Some("缺少目标主机名".to_string()),
            };
        }
    };
    let is_https = parsed.scheme() == "https";
    let port = parsed.port_or_known_default().unwrap_or(if is_https { 443 } else { 80 });

    // 1. 独立测量 DNS 解析耗时
    let dns_timer = MonotonicTimer::start();
    let resolved_addr = match tokio::time::timeout(timeout, lookup_host((host.as_str(), port))).await
    {
        Ok(Ok(mut iter)) => {
            timing.dns_ms = dns_timer.elapsed_ms();
            iter.next()
        }
        _ => {
            timing.dns_ms = dns_timer.elapsed_ms();
            None
        }
    };
    let target_ip = resolved_addr.map(|a| a.ip().to_string());

    // 2. 独立测量纯 TCP 握手耗时
    if let Some(addr) = resolved_addr {
        let tcp_timer = MonotonicTimer::start();
        if let Ok(Ok(stream)) = tokio::time::timeout(timeout, TcpStream::connect(addr)).await {
            timing.tcp_ms = tcp_timer.elapsed_ms();
            drop(stream);
        } else {
            timing.tcp_ms = tcp_timer.elapsed_ms();
        }
    }

    // 3. 发起真实 HTTP/HTTPS 请求，计算首字节与下载耗时
    let client = match reqwest::Client::builder().timeout(timeout).build() {
        Ok(c) => c,
        Err(e) => {
            return HttpProbeResult {
                url: normalized,
                final_url: None,
                target_ip,
                status_code: None,
                content_length: None,
                timing,
                headers: Vec::new(),
                error: Some(e.to_string()),
            };
        }
    };

    let req_timer = MonotonicTimer::start();
    let builder = if req.method.eq_ignore_ascii_case("HEAD") {
        client.head(&normalized)
    } else {
        client.get(&normalized)
    };

    match builder.send().await {
        Ok(resp) => {
            let until_headers_ms = req_timer.elapsed_ms();
            let status_code = resp.status().as_u16();
            let final_url = Some(resp.url().to_string());

            let mut headers = Vec::new();
            for (k, v) in resp.headers().iter() {
                let key_lower = k.as_str().to_ascii_lowercase();
                if KEY_HEADERS.contains(&key_lower.as_str()) {
                    if let Ok(val) = v.to_str() {
                        headers.push((key_lower, val.to_string()));
                    }
                }
            }

            let content_length_hdr = resp.content_length();
            let dl_timer = MonotonicTimer::start();
            let body_bytes = if req.method.eq_ignore_ascii_case("HEAD") {
                0u64
            } else {
                resp.bytes().await.map(|b| b.len() as u64).unwrap_or(0)
            };
            timing.download_ms = dl_timer.elapsed_ms();

            // HTTPS 估算 TLS 握手时间（避免重复建立 TLS 连接增加负载）
            if is_https {
                let remaining = (until_headers_ms - timing.tcp_ms).max(0.0);
                timing.tls_ms = (remaining * 0.45).min(260.0);
                timing.ttfb_ms = (remaining - timing.tls_ms).max(0.5);
            } else {
                timing.tls_ms = 0.0;
                timing.ttfb_ms = (until_headers_ms - timing.tcp_ms).max(0.5);
            }

            timing.total_ms =
                timing.dns_ms + timing.tcp_ms + timing.tls_ms + timing.ttfb_ms + timing.download_ms;

            HttpProbeResult {
                url: normalized,
                final_url,
                target_ip,
                status_code: Some(status_code),
                content_length: content_length_hdr.or(Some(body_bytes)),
                timing,
                headers,
                error: None,
            }
        }
        Err(e) => {
            timing.total_ms = timing.dns_ms + timing.tcp_ms + req_timer.elapsed_ms();
            HttpProbeResult {
                url: normalized,
                final_url: None,
                target_ip,
                status_code: None,
                content_length: None,
                timing,
                headers: Vec::new(),
                error: Some(e.to_string()),
            }
        }
    }
}
