//! 跨平台免提权 MTR 逐跳路由追踪探针
//!
//! 平台抽象（PAL）：
//! - macOS: 调用系统自带免密 setuid `/usr/sbin/traceroute -n -q 1` 完成单轮逐跳探测，
//!   彻底绕开 Darwin 内核非特权 `SOCK_DGRAM ICMP` 丢弃 `Type 11 Time Exceeded` 报文的限制
//! - Windows: 原生 `IcmpSendEcho` 配合 `IP_OPTION_INFORMATION.Ttl` 实现免管理员逐跳追踪
//! - 异步 ASN / 中文归属地查询（内网秒判，公网非阻塞查询并由调度器缓存）

#[cfg(target_os = "windows")]
use crate::clock::MonotonicTimer;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

/// MTR 任务配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MtrConfig {
    pub target: String,
    #[serde(default = "default_max_hops")]
    pub max_hops: u8,
    #[serde(default = "default_interval_ms")]
    pub interval_ms: u64,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    pub count: Option<u64>,
}

fn default_max_hops() -> u8 {
    30
}

fn default_interval_ms() -> u64 {
    1000
}

fn default_timeout_ms() -> u64 {
    1500
}

/// 单个跳点的累计统计信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MtrHopStat {
    pub hop: u8,
    pub ip: Option<String>,
    pub hostname: Option<String>,
    pub asn: Option<String>,
    pub location: Option<String>,
    pub sent: u64,
    pub received: u64,
    pub lost: u64,
    pub loss_percent: f64,
    pub last_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub best_ms: Option<f64>,
    pub worst_ms: Option<f64>,
    pub stdev_ms: Option<f64>,
}

/// 推送至前端的 MTR 聚合快照
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MtrSnapshot {
    pub task_id: String,
    pub target: String,
    pub resolved_ip: String,
    pub running: bool,
    pub round: u64,
    pub reached_hop: Option<u8>,
    pub hops: Vec<MtrHopStat>,
}

/// 单跳探测结果
#[derive(Debug, Clone, PartialEq)]
pub struct HopProbeResult {
    pub hop: u8,
    pub responder_ip: Option<Ipv4Addr>,
    pub rtt_ms: Option<f64>,
    pub reached_target: bool,
}

/// 判断是否为局域网/保留 IPv4 地址段
pub fn is_private_or_reserved_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || (octets[0] == 100 && (64..=127).contains(&octets[1])) // CGNAT 100.64.0.0/10
        || (octets[0] == 198 && (18..=19).contains(&octets[1])) // Benchmarking / Proxy Fake-IP
}

/// 异步查询 IP 的 ASN 与中文归属地（超时 3 秒，失败优雅返回 None）
pub async fn lookup_ip_meta(ip_str: &str) -> (Option<String>, Option<String>) {
    if let Ok(v4) = ip_str.parse::<Ipv4Addr>() {
        if is_private_or_reserved_ipv4(v4) {
            return (Some("LAN".to_string()), Some("本地/私网".to_string()));
        }
    }

    #[derive(Deserialize)]
    struct IpApiResp {
        status: Option<String>,
        country: Option<String>,
        #[serde(rename = "regionName")]
        region_name: Option<String>,
        city: Option<String>,
        isp: Option<String>,
        #[serde(rename = "as")]
        as_field: Option<String>,
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(_) => return (None, None),
    };

    let url = format!(
        "http://ip-api.com/json/{}?lang=zh-CN&fields=status,country,regionName,city,isp,as",
        ip_str
    );

    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(_) => return (None, None),
    };

    let data = match resp.json::<IpApiResp>().await {
        Ok(d) => d,
        Err(_) => return (None, None),
    };

    if data.status.as_deref() != Some("success") {
        return (None, None);
    }

    // 仅提取 AS 编号（如 "AS4134"）
    let asn = data
        .as_field
        .as_deref()
        .and_then(|s| s.split_whitespace().next())
        .map(|s| s.to_string());

    let mut loc_parts: Vec<String> = Vec::new();
    for p in [data.country, data.region_name, data.city, data.isp]
        .into_iter()
        .flatten()
    {
        let trimmed = p.trim();
        if !trimmed.is_empty() && !loc_parts.iter().any(|x| x == trimmed) {
            loc_parts.push(trimmed.to_string());
        }
    }
    let location = if loc_parts.is_empty() {
        None
    } else {
        Some(loc_parts.join(" "))
    };

    (asn, location)
}

/// 解析 macOS `/usr/sbin/traceroute -n -q 1` 输出文本
pub fn parse_traceroute_output(
    stdout: &str,
    target_ip: Option<Ipv4Addr>,
    max_hops: u8,
) -> Vec<HopProbeResult> {
    let mut results = Vec::new();
    for line in stdout.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.is_empty() {
            continue;
        }
        let hop = match tokens[0].parse::<u8>() {
            Ok(h) if h >= 1 && h <= max_hops => h,
            _ => continue,
        };

        if tokens.len() < 2 || tokens[1] == "*" {
            results.push(HopProbeResult {
                hop,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            });
            continue;
        }

        // 部分路由器行可能是 `1  192.168.1.1  2.345 ms` 或 `2  192.168.1.2  !H`
        let responder_ip = tokens
            .iter()
            .skip(1)
            .find_map(|tok| tok.trim_matches(|c| c == '(' || c == ')').parse::<Ipv4Addr>().ok());

        let rtt_ms = tokens.windows(2).find_map(|pair| {
            if pair[1].eq_ignore_ascii_case("ms") {
                pair[0].parse::<f64>().ok()
            } else {
                None
            }
        });

        let reached_target = match (responder_ip, target_ip) {
            (Some(resp), Some(tgt)) => resp == tgt,
            _ => false,
        };

        results.push(HopProbeResult {
            hop,
            responder_ip,
            rtt_ms,
            reached_target,
        });
    }
    results
}

/// macOS 单轮逐跳探测：调用系统自带免密 setuid `/usr/sbin/traceroute`
#[cfg(target_os = "macos")]
pub async fn probe_round_macos(
    target: IpAddr,
    max_hops: u8,
    timeout: Duration,
) -> Vec<HopProbeResult> {
    let target_v4 = match target {
        IpAddr::V4(v4) => Some(v4),
        IpAddr::V6(_) => None,
    };
    let target_str = target.to_string();
    let wait_sec = timeout.as_secs().clamp(1, 5).to_string();
    let max_hops_str = max_hops.clamp(1, 64).to_string();

    tokio::task::spawn_blocking(move || {
        // 使用 UDP 默认模式；若超时或失败再尝试 -I (ICMP) 兜底
        let run_tr = |use_icmp: bool| -> Vec<HopProbeResult> {
            let mut cmd = std::process::Command::new("/usr/sbin/traceroute");
            cmd.arg("-n").arg("-q").arg("1").arg("-w").arg(&wait_sec).arg("-m").arg(&max_hops_str);
            if use_icmp {
                cmd.arg("-I");
            }
            cmd.arg(&target_str);

            match cmd.output() {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    parse_traceroute_output(&stdout, target_v4, max_hops)
                }
                Err(_) => Vec::new(),
            }
        };

        let udp_res = run_tr(false);
        let has_any_reply = udp_res.iter().any(|h| h.responder_ip.is_some());
        if has_any_reply {
            udp_res
        } else {
            let icmp_res = run_tr(true);
            if icmp_res.iter().any(|h| h.responder_ip.is_some()) {
                icmp_res
            } else {
                udp_res
            }
        }
    })
    .await
    .unwrap_or_default()
}

/// 对指定 TTL 执行单次异步探测（Windows / 其他平台）
pub async fn probe_hop(
    target: IpAddr,
    ttl: u8,
    seq: u64,
    timeout: Duration,
) -> HopProbeResult {
    let ipv4 = match target {
        IpAddr::V4(v4) => v4,
        IpAddr::V6(_) => {
            return HopProbeResult {
                hop: ttl,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            };
        }
    };

    let seq_u16 = (seq & 0xFFFF) as u16;
    match tokio::task::spawn_blocking(move || platform_probe_hop_v4(ipv4, ttl, seq_u16, timeout))
        .await
    {
        Ok(res) => res,
        Err(_) => HopProbeResult {
            hop: ttl,
            responder_ip: None,
            rtt_ms: None,
            reached_target: false,
        },
    }
}

#[cfg(target_os = "windows")]
fn platform_probe_hop_v4(
    target: Ipv4Addr,
    ttl: u8,
    _seq: u16,
    timeout: Duration,
) -> HopProbeResult {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY, IP_OPTION_INFORMATION,
        IP_SUCCESS, IP_TTL_EXPIRED_TRANSIT,
    };

    unsafe {
        let handle = IcmpCreateFile();
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return HopProbeResult {
                hop: ttl,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            };
        }

        struct HandleGuard(*mut core::ffi::c_void);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                unsafe {
                    IcmpCloseHandle(self.0);
                }
            }
        }
        let _guard = HandleGuard(handle);

        let payload = [0x42u8; 32];
        let reply_size = std::mem::size_of::<ICMP_ECHO_REPLY>() + payload.len() + 64;
        let mut reply_buf = vec![0u8; reply_size];
        let dest_addr = u32::from_ne_bytes(target.octets());
        let timeout_ms = timeout.as_millis().clamp(100, 10_000) as u32;

        let mut ip_opts = IP_OPTION_INFORMATION {
            Ttl: ttl,
            Tos: 0,
            Flags: 0,
            OptionsSize: 0,
            OptionsData: std::ptr::null_mut(),
        };

        let timer = MonotonicTimer::start();
        let ret = IcmpSendEcho(
            handle,
            dest_addr,
            payload.as_ptr() as *const _,
            payload.len() as u16,
            &mut ip_opts as *mut _ as *const _,
            reply_buf.as_mut_ptr() as *mut _,
            reply_buf.len() as u32,
            timeout_ms,
        );
        let rtt_ms = timer.elapsed_ms();

        if ret == 0 {
            return HopProbeResult {
                hop: ttl,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            };
        }

        let reply = &*(reply_buf.as_ptr() as *const ICMP_ECHO_REPLY);
        let responder_ip = Ipv4Addr::from(reply.Address.to_ne_bytes());
        if reply.Status == IP_SUCCESS {
            HopProbeResult {
                hop: ttl,
                responder_ip: Some(responder_ip),
                rtt_ms: Some(rtt_ms),
                reached_target: true,
            }
        } else if reply.Status == IP_TTL_EXPIRED_TRANSIT {
            HopProbeResult {
                hop: ttl,
                responder_ip: Some(responder_ip),
                rtt_ms: Some(rtt_ms),
                reached_target: responder_ip == target,
            }
        } else {
            HopProbeResult {
                hop: ttl,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn platform_probe_hop_v4(
    _target: Ipv4Addr,
    ttl: u8,
    _seq: u16,
    _timeout: Duration,
) -> HopProbeResult {
    HopProbeResult {
        hop: ttl,
        responder_ip: None,
        rtt_ms: None,
        reached_target: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_macos_traceroute_lines() {
        let sample = "\
 1  192.168.1.1  1.425 ms
 2  100.64.0.1  5.120 ms
 3  *
 4  223.5.5.5  18.770 ms
";
        let target = "223.5.5.5".parse().ok();
        let hops = parse_traceroute_output(sample, target, 30);
        assert_eq!(hops.len(), 4);
        assert_eq!(hops[0].responder_ip, Some("192.168.1.1".parse().unwrap()));
        assert!((hops[0].rtt_ms.unwrap() - 1.425).abs() < 1e-4);
        assert!(!hops[0].reached_target);
        assert_eq!(hops[2].responder_ip, None);
        assert_eq!(hops[2].rtt_ms, None);
        assert!(hops[3].reached_target);
    }

    #[test]
    fn detects_private_and_cgnat_ips() {
        assert!(is_private_or_reserved_ipv4("192.168.1.1".parse().unwrap()));
        assert!(is_private_or_reserved_ipv4("100.64.10.1".parse().unwrap()));
        assert!(!is_private_or_reserved_ipv4("223.5.5.5".parse().unwrap()));
    }
}
