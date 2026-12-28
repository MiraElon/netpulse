//! 跨平台免提权 ICMP Ping 探针
//!
//! 平台抽象（PAL）：
//! - macOS: 使用 Darwin 内核支持的非特权 `SOCK_DGRAM` + `IPPROTO_ICMP` Socket，免 sudo 运行
//! - Windows: 使用原生 `IcmpCreateFile` + `IcmpSendEcho` API，本地开发免管理员权限即可调试

use crate::clock::{unix_timestamp_ms, MonotonicTimer};
use crate::probes::{ProbeSample, SampleStatus};
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

/// 执行单次 ICMP Ping 探测
pub async fn probe_once(
    seq: u64,
    ip: IpAddr,
    payload_bytes: usize,
    timeout: Duration,
) -> ProbeSample {
    let ts = unix_timestamp_ms();
    let ipv4 = match ip {
        IpAddr::V4(v4) => v4,
        IpAddr::V6(_) => {
            return ProbeSample {
                seq,
                timestamp_ms: ts,
                status: SampleStatus::Error,
                rtt_ms: None,
                ttl: None,
                target_ip: Some(ip.to_string()),
                error: Some("ICMPv6 将在下一迭代补齐，当前优先支持 IPv4".to_string()),
            };
        }
    };

    let clamped_payload = payload_bytes.clamp(8, 1400);
    let seq_u16 = (seq & 0xFFFF) as u16;

    // 放入阻塞池执行系统调用，避免卡住 Tokio 异步工作线程
    match tokio::task::spawn_blocking(move || {
        platform_ping_v4(ipv4, seq_u16, clamped_payload, timeout)
    })
    .await
    {
        Ok(Ok((rtt_ms, ttl))) => ProbeSample {
            seq,
            timestamp_ms: ts,
            status: SampleStatus::Success,
            rtt_ms: Some(rtt_ms),
            ttl,
            target_ip: Some(ipv4.to_string()),
            error: None,
        },
        Ok(Err(PingFail::Timeout)) => ProbeSample {
            seq,
            timestamp_ms: ts,
            status: SampleStatus::Timeout,
            rtt_ms: None,
            ttl: None,
            target_ip: Some(ipv4.to_string()),
            error: Some(format!("Request Timeout ({}ms)", timeout.as_millis())),
        },
        Ok(Err(PingFail::Error(msg))) => ProbeSample {
            seq,
            timestamp_ms: ts,
            status: SampleStatus::Error,
            rtt_ms: None,
            ttl: None,
            target_ip: Some(ipv4.to_string()),
            error: Some(msg),
        },
        Err(join_err) => ProbeSample {
            seq,
            timestamp_ms: ts,
            status: SampleStatus::Error,
            rtt_ms: None,
            ttl: None,
            target_ip: Some(ipv4.to_string()),
            error: Some(format!("内部调度异常: {}", join_err)),
        },
    }
}

enum PingFail {
    Timeout,
    Error(String),
}

/// 计算 RFC 1071 ICMP 校验和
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

/// macOS 非特权 DGRAM ICMP 实现（无需 root）
#[cfg(target_os = "macos")]
fn platform_ping_v4(
    target: Ipv4Addr,
    seq: u16,
    payload_bytes: usize,
    timeout: Duration,
) -> std::result::Result<(f64, Option<u8>), PingFail> {
    use socket2::{Domain, Protocol, SockAddr, Socket, Type};
    use std::mem::MaybeUninit;
    use std::net::SocketAddrV4;

    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::ICMPV4))
        .map_err(|e| PingFail::Error(format!("创建非特权 ICMP Socket 失败: {}", e)))?;

    socket
        .set_read_timeout(Some(timeout))
        .map_err(|e| PingFail::Error(e.to_string()))?;
    socket
        .set_write_timeout(Some(timeout))
        .map_err(|e| PingFail::Error(e.to_string()))?;

    let ident = (std::process::id() & 0xFFFF) as u16;
    let mut packet = vec![0u8; 8 + payload_bytes];
    packet[0] = 8; // ICMP Echo Request
    packet[1] = 0; // Code 0
    packet[4..6].copy_from_slice(&ident.to_be_bytes());
    packet[6..8].copy_from_slice(&seq.to_be_bytes());
    for (i, b) in packet[8..].iter_mut().enumerate() {
        *b = (i & 0xFF) as u8;
    }
    let cksum = icmp_checksum(&packet);
    packet[2..4].copy_from_slice(&cksum.to_be_bytes());

    let dest = SockAddr::from(SocketAddrV4::new(target, 0));
    let timer = MonotonicTimer::start();
    socket
        .send_to(&packet, &dest)
        .map_err(|e| PingFail::Error(format!("发送 ICMP 包失败: {}", e)))?;

    let mut recv_buf = [MaybeUninit::uninit(); 2048];
    loop {
        if timer.elapsed() >= timeout {
            return Err(PingFail::Timeout);
        }
        match socket.recv_from(&mut recv_buf) {
            Ok((n, _)) => {
                let rtt_ms = timer.elapsed_ms();
                // SAFETY: `recv_from` 已初始化前 n 个字节
                let bytes = unsafe {
                    std::slice::from_raw_parts(recv_buf.as_ptr() as *const u8, n)
                };
                if bytes.len() < 28 {
                    continue;
                }
                // Darwin DGRAM ICMP 返回数据包含 IPv4 首部
                let ihl = ((bytes[0] & 0x0F) as usize) * 4;
                let ttl = Some(bytes[8]);
                if bytes.len() < ihl + 8 {
                    continue;
                }
                let icmp = &bytes[ihl..];
                let icmp_type = icmp[0];
                let reply_seq = u16::from_be_bytes([icmp[6], icmp[7]]);
                if icmp_type == 0 && reply_seq == seq {
                    return Ok((rtt_ms, ttl));
                }
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                return Err(PingFail::Timeout);
            }
            Err(e) => return Err(PingFail::Error(e.to_string())),
        }
    }
}

/// Windows 原生 IcmpSendEcho 实现（本地开发调试免提权）
#[cfg(target_os = "windows")]
fn platform_ping_v4(
    target: Ipv4Addr,
    _seq: u16,
    payload_bytes: usize,
    timeout: Duration,
) -> std::result::Result<(f64, Option<u8>), PingFail> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY, IP_REQ_TIMED_OUT,
        IP_SUCCESS,
    };

    unsafe {
        let handle = IcmpCreateFile();
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(PingFail::Error("IcmpCreateFile 调用失败".to_string()));
        }

        // 确保任何退出路径都关闭句柄
        struct HandleGuard(*mut core::ffi::c_void);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                unsafe {
                    IcmpCloseHandle(self.0);
                }
            }
        }
        let _guard = HandleGuard(handle);

        let payload = vec![0x42u8; payload_bytes];
        let reply_size = std::mem::size_of::<ICMP_ECHO_REPLY>() + payload_bytes + 64;
        let mut reply_buf = vec![0u8; reply_size];

        // Windows IcmpSendEcho 需要网络字节序 u32（in_addr）
        let dest_addr = u32::from_ne_bytes(target.octets());
        let timeout_ms = timeout.as_millis().clamp(100, 30_000) as u32;

        let timer = MonotonicTimer::start();
        let ret = IcmpSendEcho(
            handle,
            dest_addr,
            payload.as_ptr() as *const _,
            payload.len() as u16,
            std::ptr::null(),
            reply_buf.as_mut_ptr() as *mut _,
            reply_buf.len() as u32,
            timeout_ms,
        );
        let rtt_ms = timer.elapsed_ms();

        if ret == 0 {
            return Err(PingFail::Timeout);
        }

        let reply = &*(reply_buf.as_ptr() as *const ICMP_ECHO_REPLY);
        if reply.Status == IP_SUCCESS {
            Ok((rtt_ms, Some(reply.Options.Ttl)))
        } else if reply.Status == IP_REQ_TIMED_OUT {
            Err(PingFail::Timeout)
        } else {
            Err(PingFail::Error(format!("ICMP 状态码: {}", reply.Status)))
        }
    }
}

/// 其他平台兜底实现（确保非 macOS/Windows 环境编译通过）
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn platform_ping_v4(
    _target: Ipv4Addr,
    _seq: u16,
    _payload_bytes: usize,
    _timeout: Duration,
) -> std::result::Result<(f64, Option<u8>), PingFail> {
    Err(PingFail::Error("当前平台暂未启用 ICMP Ping 实现".to_string()))
}
