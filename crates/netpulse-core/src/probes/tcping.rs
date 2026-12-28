//! TCPing 探针实现
//!
//! 特点：
//! - 仅对纯 TCP 三次握手（connect）使用单调时钟计时，完全剥离 DNS 解析耗时
//! - 精确区分 `Success (SYN-ACK)`、`Refused (RST)`、`Timeout` 与其他网络错误
//! - 依赖 Rust RAII，连接完成即刻 Drop 释放 Socket FD，避免句柄泄漏

use crate::clock::{unix_timestamp_ms, MonotonicTimer};
use crate::probes::{ProbeSample, SampleStatus};
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use tokio::net::TcpStream;

/// 执行单次 TCPing 探测
pub async fn probe_once(seq: u64, ip: IpAddr, port: u16, timeout: Duration) -> ProbeSample {
    let addr = SocketAddr::new(ip, port);
    let ts = unix_timestamp_ms();
    let timer = MonotonicTimer::start();

    match tokio::time::timeout(timeout, TcpStream::connect(addr)).await {
        Ok(Ok(stream)) => {
            let rtt_ms = timer.elapsed_ms();
            // 主动释放连接，避免 TIME_WAIT/句柄堆积
            drop(stream);
            ProbeSample {
                seq,
                timestamp_ms: ts,
                status: SampleStatus::Success,
                rtt_ms: Some(rtt_ms),
                ttl: None,
                target_ip: Some(ip.to_string()),
                error: None,
            }
        }
        Ok(Err(err)) => {
            let rtt_ms = timer.elapsed_ms();
            if err.kind() == ErrorKind::ConnectionRefused {
                ProbeSample {
                    seq,
                    timestamp_ms: ts,
                    status: SampleStatus::Refused,
                    rtt_ms: Some(rtt_ms),
                    ttl: None,
                    target_ip: Some(ip.to_string()),
                    error: Some("Connection Refused (RST)".to_string()),
                }
            } else {
                ProbeSample {
                    seq,
                    timestamp_ms: ts,
                    status: SampleStatus::Error,
                    rtt_ms: None,
                    ttl: None,
                    target_ip: Some(ip.to_string()),
                    error: Some(err.to_string()),
                }
            }
        }
        Err(_) => ProbeSample {
            seq,
            timestamp_ms: ts,
            status: SampleStatus::Timeout,
            rtt_ms: None,
            ttl: None,
            target_ip: Some(ip.to_string()),
            error: Some(format!("Timeout ({}ms)", timeout.as_millis())),
        },
    }
}
