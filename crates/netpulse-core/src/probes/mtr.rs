//! 跨平台免提权 MTR 逐跳路由追踪探针
//!
//! 平台抽象（PAL）：
//! - macOS: 非特权 `SOCK_DGRAM` + `IPPROTO_ICMP` Socket，配合 `set_ttl` 实现免 sudo 逐跳追踪
//! - Windows: 原生 `IcmpSendEcho` 配合 `IP_OPTION_INFORMATION.Ttl` 实现免管理员逐跳追踪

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
#[derive(Debug, Clone)]
pub struct HopProbeResult {
    pub hop: u8,
    pub responder_ip: Option<Ipv4Addr>,
    pub rtt_ms: Option<f64>,
    pub reached_target: bool,
}

/// 对指定 TTL 执行单次异步探测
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

#[cfg(target_os = "macos")]
fn icmp_checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    let mut chunks = data.chunks_exact(2);
    for chunk in &mut chunks {
        sum += u16::from_be_bytes([chunk[0], chunk[1]]) as u32;
    }
    if let Some(&rem) = chunks.remainder().first() {
        sum += (rem as u32) << 8;
    }
    while (sum >> 16) != 0 {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    !(sum as u16)
}

#[cfg(target_os = "macos")]
fn platform_probe_hop_v4(
    target: Ipv4Addr,
    ttl: u8,
    seq: u16,
    timeout: Duration,
) -> HopProbeResult {
    use socket2::{Domain, Protocol, SockAddr, Socket, Type};
    use std::mem::MaybeUninit;
    use std::net::SocketAddrV4;

    let socket = match Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::ICMPV4)) {
        Ok(s) => s,
        Err(_) => {
            return HopProbeResult {
                hop: ttl,
                responder_ip: None,
                rtt_ms: None,
                reached_target: false,
            };
        }
    };

    let _ = socket.set_ttl(ttl as u32);
    let _ = socket.set_read_timeout(Some(timeout));
    let _ = socket.set_write_timeout(Some(timeout));

    let ident = ((std::process::id() as u16).wrapping_add(ttl as u16)) & 0xFFFF;
    let mut packet = vec![0u8; 40];
    packet[0] = 8; // Echo Request
    packet[1] = 0;
    packet[4..6].copy_from_slice(&ident.to_be_bytes());
    packet[6..8].copy_from_slice(&seq.to_be_bytes());
    let cksum = icmp_checksum(&packet);
    packet[2..4].copy_from_slice(&cksum.to_be_bytes());

    let dest = SockAddr::from(SocketAddrV4::new(target, 0));
    let timer = MonotonicTimer::start();
    if socket.send_to(&packet, &dest).is_err() {
        return HopProbeResult {
            hop: ttl,
            responder_ip: None,
            rtt_ms: None,
            reached_target: false,
        };
    }

    let mut recv_buf = [MaybeUninit::uninit(); 1024];
    while timer.elapsed() < timeout {
        match socket.recv_from(&mut recv_buf) {
            Ok((n, src_addr)) => {
                let rtt_ms = timer.elapsed_ms();
                let bytes = unsafe {
                    std::slice::from_raw_parts(recv_buf.as_ptr() as *const u8, n)
                };
                if bytes.len() < 28 {
                    continue;
                }
                let ihl = ((bytes[0] & 0x0F) as usize) * 4;
                if bytes.len() < ihl + 8 {
                    continue;
                }
                let icmp = &bytes[ihl..];
                let icmp_type = icmp[0];
                let responder_ip = src_addr.as_socket_ipv4().map(|a| *a.ip());

                // 0 = Echo Reply（到达终点），11 = Time Exceeded（中间跳）
                if icmp_type == 0 {
                    let reply_seq = u16::from_be_bytes([icmp[6], icmp[7]]);
                    if reply_seq == seq {
                        return HopProbeResult {
                            hop: ttl,
                            responder_ip: responder_ip.or(Some(target)),
                            rtt_ms: Some(rtt_ms),
                            reached_target: true,
                        };
                    }
                } else if icmp_type == 11 {
                    return HopProbeResult {
                        hop: ttl,
                        responder_ip,
                        rtt_ms: Some(rtt_ms),
                        reached_target: responder_ip == Some(target),
                    };
                }
            }
            Err(_) => break,
        }
    }

    HopProbeResult {
        hop: ttl,
        responder_ip: None,
        rtt_ms: None,
        reached_target: false,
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

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
