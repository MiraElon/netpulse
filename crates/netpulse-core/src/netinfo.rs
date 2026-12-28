//! 本机网络信息采集模块（Local Network Info）
//!
//! 展示活跃网卡、IPv4/IPv6、默认网关、DNS、系统代理状态及公网出口信息。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::IpAddr;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkInterfaceInfo {
    pub name: String,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyInfo {
    pub enabled: bool,
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub socks_proxy: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicIpInfo {
    pub ip: String,
    pub org: Option<String>,
    pub city: Option<String>,
    pub region: Option<String>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalNetworkSnapshot {
    pub os: String,
    pub default_interface: Option<String>,
    pub default_mac: Option<String>,
    pub default_gateway: Option<String>,
    pub dns_servers: Vec<String>,
    pub proxy: ProxyInfo,
    pub interfaces: Vec<NetworkInterfaceInfo>,
}

/// 同步采集本机网卡、默认网关、DNS 与系统代理信息
pub fn collect_local_network_info() -> LocalNetworkSnapshot {
    let default_iface = default_net::get_default_interface().ok();
    let default_name = default_iface.as_ref().map(|i| i.name.clone());
    let default_mac = default_iface
        .as_ref()
        .and_then(|i| i.mac_addr.as_ref().map(|m| m.address()));
    let default_gateway = default_iface
        .as_ref()
        .and_then(|i| i.gateway.as_ref().map(|g| g.ip_addr.to_string()))
        .or_else(|| {
            default_net::get_default_gateway()
                .ok()
                .map(|g| g.ip_addr.to_string())
        });
    let dns_servers: Vec<String> = detect_dns_servers();

    let mut grouped: BTreeMap<String, NetworkInterfaceInfo> = BTreeMap::new();
    if let Ok(addrs) = if_addrs::get_if_addrs() {
        for iface in addrs {
            if iface.is_loopback() {
                continue;
            }
            let entry = grouped
                .entry(iface.name.clone())
                .or_insert_with(|| NetworkInterfaceInfo {
                    name: iface.name.clone(),
                    ipv4: Vec::new(),
                    ipv6: Vec::new(),
                    is_default: default_name.as_deref() == Some(iface.name.as_str()),
                });

            match iface.ip() {
                IpAddr::V4(v4) => {
                    let s = v4.to_string();
                    if !entry.ipv4.contains(&s) {
                        entry.ipv4.push(s);
                    }
                }
                IpAddr::V6(v6) => {
                    let s = v6.to_string();
                    if !entry.ipv6.contains(&s) {
                        entry.ipv6.push(s);
                    }
                }
            }
        }
    }

    let mut interfaces: Vec<NetworkInterfaceInfo> = grouped.into_values().collect();
    // 默认出口网卡排在最前面
    interfaces.sort_by(|a, b| b.is_default.cmp(&a.is_default).then(a.name.cmp(&b.name)));

    LocalNetworkSnapshot {
        os: std::env::consts::OS.to_string(),
        default_interface: default_name,
        default_mac,
        default_gateway,
        dns_servers,
        proxy: detect_system_proxy(),
        interfaces,
    }
}

/// 跨平台采集系统 DNS 服务器列表
fn detect_dns_servers() -> Vec<String> {
    let mut servers = Vec::new();

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("scutil").arg("--dns").output() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("nameserver[") {
                    if let Some(val) = rest.split(':').nth(1) {
                        let ip = val.trim();
                        if ip.parse::<IpAddr>().is_ok() && !servers.contains(&ip.to_string()) {
                            servers.push(ip.to_string());
                        }
                    }
                }
            }
        }
        if servers.is_empty() {
            if let Ok(content) = std::fs::read_to_string("/etc/resolv.conf") {
                for line in content.lines() {
                    if let Some(rest) = line.trim().strip_prefix("nameserver") {
                        let ip = rest.trim();
                        if ip.parse::<IpAddr>().is_ok() && !servers.contains(&ip.to_string()) {
                            servers.push(ip.to_string());
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-DnsClientServerAddress -AddressFamily IPv4 | Select-Object -ExpandProperty ServerAddresses",
            ])
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                let ip = line.trim();
                if ip.parse::<IpAddr>().is_ok() && !servers.contains(&ip.to_string()) {
                    servers.push(ip.to_string());
                }
            }
        }
    }

    servers.truncate(6);
    servers
}

/// 检测系统/环境代理配置
fn detect_system_proxy() -> ProxyInfo {
    let http_env = std::env::var("HTTP_PROXY")
        .or_else(|_| std::env::var("http_proxy"))
        .ok();
    let https_env = std::env::var("HTTPS_PROXY")
        .or_else(|_| std::env::var("https_proxy"))
        .ok();
    let socks_env = std::env::var("ALL_PROXY")
        .or_else(|_| std::env::var("all_proxy"))
        .ok();

    #[cfg(target_os = "macos")]
    {
        if let Some(mac_proxy) = detect_macos_scutil_proxy() {
            return mac_proxy;
        }
    }

    let enabled = http_env.is_some() || https_env.is_some() || socks_env.is_some();
    ProxyInfo {
        enabled,
        http_proxy: http_env,
        https_proxy: https_env,
        socks_proxy: socks_env,
    }
}

#[cfg(target_os = "macos")]
fn detect_macos_scutil_proxy() -> Option<ProxyInfo> {
    let output = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);

    let parse_val = |key: &str| -> Option<String> {
        text.lines().find_map(|line| {
            let trimmed = line.trim();
            if trimmed.starts_with(key) {
                trimmed.split(':').nth(1).map(|v| v.trim().to_string())
            } else {
                None
            }
        })
    };

    let http_on = parse_val("HTTPEnable").as_deref() == Some("1");
    let https_on = parse_val("HTTPSEnable").as_deref() == Some("1");
    let socks_on = parse_val("SOCKSEnable").as_deref() == Some("1");

    let http_proxy = if http_on {
        match (parse_val("HTTPProxy"), parse_val("HTTPPort")) {
            (Some(h), Some(p)) => Some(format!("http://{}:{}", h, p)),
            _ => None,
        }
    } else {
        None
    };

    let https_proxy = if https_on {
        match (parse_val("HTTPSProxy"), parse_val("HTTPSPort")) {
            (Some(h), Some(p)) => Some(format!("http://{}:{}", h, p)),
            _ => None,
        }
    } else {
        None
    };

    let socks_proxy = if socks_on {
        match (parse_val("SOCKSProxy"), parse_val("SOCKSPort")) {
            (Some(h), Some(p)) => Some(format!("socks5://{}:{}", h, p)),
            _ => None,
        }
    } else {
        None
    };

    Some(ProxyInfo {
        enabled: http_proxy.is_some() || https_proxy.is_some() || socks_proxy.is_some(),
        http_proxy,
        https_proxy,
        socks_proxy,
    })
}

/// 异步获取公网出口 IP 与归属地信息（超时 4 秒，失败返回 None）
pub async fn fetch_public_ip_info() -> Option<PublicIpInfo> {
    #[derive(Deserialize)]
    struct IpInfoResp {
        ip: String,
        org: Option<String>,
        city: Option<String>,
        region: Option<String>,
        country: Option<String>,
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .ok()?;

    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if let Ok(data) = resp.json::<IpInfoResp>().await {
            return Some(PublicIpInfo {
                ip: data.ip,
                org: data.org,
                city: data.city,
                region: data.region,
                country: data.country,
            });
        }
    }

    // 备用纯 IP 查询
    #[derive(Deserialize)]
    struct IpifyResp {
        ip: String,
    }
    let resp = client
        .get("https://api.ipify.org?format=json")
        .send()
        .await
        .ok()?;
    let data = resp.json::<IpifyResp>().await.ok()?;
    Some(PublicIpInfo {
        ip: data.ip,
        org: None,
        city: None,
        region: None,
        country: None,
    })
}
