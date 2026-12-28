//! 轻量级零额外依赖 RFC 1035 DNS 多源并行对比探针
//!
//! 特点：
//! - 直接构造标准 UDP DNS Query 报文，支持 `A / AAAA / CNAME / MX / TXT / NS`
//! - 全程使用 `MonotonicTimer` 测时
//! - 使用 `JoinSet` 并行查询多台公共或自定义 DNS，并自动比对解析结果一致性

use crate::clock::MonotonicTimer;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::task::JoinSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsServerSpec {
    pub name: String,
    pub ip: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsCompareRequest {
    pub domain: String,
    pub record_type: String,
    #[serde(default)]
    pub servers: Vec<DnsServerSpec>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_timeout_ms() -> u64 {
    3000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsServerResult {
    pub server_name: String,
    pub server_ip: String,
    pub status: String,
    pub rtt_ms: Option<f64>,
    pub records: Vec<String>,
    pub ttl: Option<u32>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsCompareReport {
    pub domain: String,
    pub record_type: String,
    pub results: Vec<DnsServerResult>,
    pub consistent: bool,
}

fn qtype_code(record_type: &str) -> u16 {
    match record_type.trim().to_ascii_uppercase().as_str() {
        "A" => 1,
        "NS" => 2,
        "CNAME" => 5,
        "MX" => 15,
        "TXT" => 16,
        "AAAA" => 28,
        _ => 1,
    }
}

/// 构造 RFC 1035 DNS 查询报文
fn build_query_packet(tx_id: u16, domain: &str, qtype: u16) -> Vec<u8> {
    let mut buf = Vec::with_capacity(64);
    buf.extend_from_slice(&tx_id.to_be_bytes());
    buf.extend_from_slice(&0x0100u16.to_be_bytes()); // Recursion Desired
    buf.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT = 1
    buf.extend_from_slice(&0u16.to_be_bytes()); // ANCOUNT = 0
    buf.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT = 0
    buf.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT = 0

    for label in domain.trim().trim_end_matches('.').split('.') {
        if label.is_empty() {
            continue;
        }
        let len = label.len().min(63);
        buf.push(len as u8);
        buf.extend_from_slice(&label.as_bytes()[..len]);
    }
    buf.push(0); // 根标签结束符
    buf.extend_from_slice(&qtype.to_be_bytes());
    buf.extend_from_slice(&1u16.to_be_bytes()); // QCLASS = IN
    buf
}

/// 读取 DNS 压缩域名
fn read_dns_name(packet: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut pos = start;
    let mut next_pos = start;
    let mut jumped = false;
    let mut guard = 0;

    while pos < packet.len() && guard < 32 {
        guard += 1;
        let len = packet[pos] as usize;
        if len == 0 {
            if !jumped {
                next_pos = pos + 1;
            }
            return Some((labels.join("."), next_pos));
        }
        if (len & 0xC0) == 0xC0 {
            if pos + 1 >= packet.len() {
                return None;
            }
            let offset = (((len & 0x3F) as usize) << 8) | (packet[pos + 1] as usize);
            if !jumped {
                next_pos = pos + 2;
                jumped = true;
            }
            pos = offset;
            continue;
        }
        let end = pos + 1 + len;
        if end > packet.len() {
            return None;
        }
        labels.push(String::from_utf8_lossy(&packet[pos + 1..end]).to_string());
        pos = end;
        if !jumped {
            next_pos = pos;
        }
    }
    None
}

/// 解析 DNS 响应报文中的 Answer 记录
fn parse_response(packet: &[u8], target_qtype: u16) -> Result<(Vec<String>, Option<u32>), String> {
    if packet.len() < 12 {
        return Err("DNS 响应报文过短".to_string());
    }
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    let rcode = flags & 0x000F;
    if rcode != 0 {
        return Err(match rcode {
            1 => "FORMERR (格式错误)".to_string(),
            2 => "SERVFAIL (服务器失败)".to_string(),
            3 => "NXDOMAIN (域名不存在)".to_string(),
            5 => "REFUSED (拒绝查询)".to_string(),
            _ => format!("RCODE={}", rcode),
        });
    }

    let qdcount = u16::from_be_bytes([packet[4], packet[5]]) as usize;
    let ancount = u16::from_be_bytes([packet[6], packet[7]]) as usize;

    let mut pos = 12;
    for _ in 0..qdcount {
        let (_, next) = read_dns_name(packet, pos).ok_or("解析 Question 失败")?;
        pos = next + 4;
        if pos > packet.len() {
            return Err("Question 越界".to_string());
        }
    }

    let mut records = Vec::new();
    let mut min_ttl: Option<u32> = None;

    for _ in 0..ancount {
        let (_, after_name) = read_dns_name(packet, pos).ok_or("解析 Answer 名称失败")?;
        if after_name + 10 > packet.len() {
            break;
        }
        let rtype = u16::from_be_bytes([packet[after_name], packet[after_name + 1]]);
        let ttl = u32::from_be_bytes([
            packet[after_name + 4],
            packet[after_name + 5],
            packet[after_name + 6],
            packet[after_name + 7],
        ]);
        let rdlen =
            u16::from_be_bytes([packet[after_name + 8], packet[after_name + 9]]) as usize;
        let rdata_start = after_name + 10;
        let rdata_end = rdata_start + rdlen;
        if rdata_end > packet.len() {
            break;
        }
        let rdata = &packet[rdata_start..rdata_end];

        let parsed = match rtype {
            1 if rdata.len() == 4 => {
                Some(Ipv4Addr::new(rdata[0], rdata[1], rdata[2], rdata[3]).to_string())
            }
            28 if rdata.len() == 16 => {
                let bytes: [u8; 16] = rdata.try_into().ok().unwrap_or([0; 16]);
                Some(Ipv6Addr::from(bytes).to_string())
            }
            2 | 5 => read_dns_name(packet, rdata_start).map(|(name, _)| name),
            15 if rdata.len() >= 3 => {
                let pref = u16::from_be_bytes([rdata[0], rdata[1]]);
                read_dns_name(packet, rdata_start + 2).map(|(name, _)| format!("{} {}", pref, name))
            }
            16 => {
                let mut chunks = Vec::new();
                let mut idx = 0;
                while idx < rdata.len() {
                    let l = rdata[idx] as usize;
                    idx += 1;
                    if idx + l <= rdata.len() {
                        chunks.push(String::from_utf8_lossy(&rdata[idx..idx + l]).to_string());
                    }
                    idx += l;
                }
                Some(chunks.join(" "))
            }
            _ => None,
        };

        if let Some(val) = parsed {
            if rtype == target_qtype || (target_qtype == 1 && rtype == 5) || records.is_empty() {
                records.push(val);
                min_ttl = Some(min_ttl.map_or(ttl, |cur| cur.min(ttl)));
            }
        }
        pos = rdata_end;
    }

    Ok((records, min_ttl))
}

async fn query_single_server(
    spec: DnsServerSpec,
    domain: String,
    qtype: u16,
    timeout: Duration,
) -> DnsServerResult {
    let ip: IpAddr = match spec.ip.trim().parse() {
        Ok(addr) => addr,
        Err(_) => {
            return DnsServerResult {
                server_name: spec.name,
                server_ip: spec.ip,
                status: "error".to_string(),
                rtt_ms: None,
                records: Vec::new(),
                ttl: None,
                error: Some("无效的 DNS IP 地址".to_string()),
            };
        }
    };

    let bind_addr = if ip.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" };
    let socket = match UdpSocket::bind(bind_addr).await {
        Ok(s) => s,
        Err(e) => {
            return DnsServerResult {
                server_name: spec.name,
                server_ip: spec.ip,
                status: "error".to_string(),
                rtt_ms: None,
                records: Vec::new(),
                ttl: None,
                error: Some(e.to_string()),
            };
        }
    };

    let dest = SocketAddr::new(ip, 53);
    let tx_id = (crate::clock::unix_timestamp_ms() & 0xFFFF) as u16;
    let query = build_query_packet(tx_id, &domain, qtype);
    let timer = MonotonicTimer::start();

    if let Err(e) = socket.send_to(&query, dest).await {
        return DnsServerResult {
            server_name: spec.name,
            server_ip: spec.ip,
            status: "error".to_string(),
            rtt_ms: None,
            records: Vec::new(),
            ttl: None,
            error: Some(e.to_string()),
        };
    }

    let mut recv_buf = [0u8; 2048];
    match tokio::time::timeout(timeout, socket.recv_from(&mut recv_buf)).await {
        Ok(Ok((n, _))) => {
            let rtt_ms = timer.elapsed_ms();
            match parse_response(&recv_buf[..n], qtype) {
                Ok((records, ttl)) => DnsServerResult {
                    server_name: spec.name,
                    server_ip: spec.ip,
                    status: "success".to_string(),
                    rtt_ms: Some(rtt_ms),
                    records,
                    ttl,
                    error: None,
                },
                Err(err_msg) => DnsServerResult {
                    server_name: spec.name,
                    server_ip: spec.ip,
                    status: "error".to_string(),
                    rtt_ms: Some(rtt_ms),
                    records: Vec::new(),
                    ttl: None,
                    error: Some(err_msg),
                },
            }
        }
        Ok(Err(e)) => DnsServerResult {
            server_name: spec.name,
            server_ip: spec.ip,
            status: "error".to_string(),
            rtt_ms: None,
            records: Vec::new(),
            ttl: None,
            error: Some(e.to_string()),
        },
        Err(_) => DnsServerResult {
            server_name: spec.name,
            server_ip: spec.ip,
            status: "timeout".to_string(),
            rtt_ms: None,
            records: Vec::new(),
            ttl: None,
            error: Some(format!("Timeout ({}ms)", timeout.as_millis())),
        },
    }
}

/// 并行对比多个 DNS 服务器的解析结果与耗时
pub async fn compare_dns(req: DnsCompareRequest) -> DnsCompareReport {
    let qtype = qtype_code(&req.record_type);
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 15_000));
    let servers = if req.servers.is_empty() {
        vec![
            DnsServerSpec { name: "阿里 DNS".to_string(), ip: "223.5.5.5".to_string() },
            DnsServerSpec { name: "腾讯 DNS".to_string(), ip: "119.29.29.29".to_string() },
            DnsServerSpec { name: "114 DNS".to_string(), ip: "114.114.114.114".to_string() },
            DnsServerSpec { name: "Cloudflare".to_string(), ip: "1.1.1.1".to_string() },
            DnsServerSpec { name: "Google DNS".to_string(), ip: "8.8.8.8".to_string() },
        ]
    } else {
        req.servers
    };

    let mut set = JoinSet::new();
    for spec in servers {
        let domain = req.domain.clone();
        set.spawn(async move { query_single_server(spec, domain, qtype, timeout).await });
    }

    let mut results = Vec::new();
    while let Some(Ok(res)) = set.join_next().await {
        results.push(res);
    }

    // 按 RTT 从快到慢排序
    results.sort_by(|a, b| {
        let ra = a.rtt_ms.unwrap_or(f64::MAX);
        let rb = b.rtt_ms.unwrap_or(f64::MAX);
        ra.partial_cmp(&rb).unwrap_or(std::cmp::Ordering::Equal)
    });

    // 判断成功返回的结果集合是否一致
    let unique_sets: BTreeSet<String> = results
        .iter()
        .filter(|r| r.status == "success" && !r.records.is_empty())
        .map(|r| {
            let mut sorted = r.records.clone();
            sorted.sort();
            sorted.join(",")
        })
        .collect();
    let consistent = unique_sets.len() <= 1;

    DnsCompareReport {
        domain: req.domain,
        record_type: req.record_type.to_uppercase(),
        results,
        consistent,
    }
}
