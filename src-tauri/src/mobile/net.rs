//! 二维码里写的局域网地址。
//!
//! 不枚举网卡：那要么新增依赖，要么各平台各写一套。用"朝外连一个 UDP 套接字"让系统路由表
//! 选出默认出口网卡的地址——`connect` 对 UDP 只是设定对端，不发任何包。VPN（utun）接管默认
//! 路由时选出来的会是 VPN 地址，这时再补一个私网段探测，手机按序尝试。
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

fn outbound_v4(target: &str) -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect(target).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if usable(ip) => Some(ip),
        _ => None,
    }
}

/// 手机能连到的地址：不是回环、不是链路本地、不是未指定。
pub fn usable(ip: Ipv4Addr) -> bool {
    !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified() && !ip.is_broadcast()
}

/// 候选地址，私网地址排前面，去重。
pub fn lan_hosts() -> Vec<String> {
    let mut found: Vec<Ipv4Addr> = Vec::new();
    // 公网目标选出默认出口；私网目标在 VPN 接管默认路由时仍能选出局域网网卡。
    for target in [
        "8.8.8.8:80",
        "192.168.0.1:80",
        "10.0.0.1:80",
        "172.16.0.1:80",
    ] {
        if let Some(ip) = outbound_v4(target) {
            if !found.contains(&ip) {
                found.push(ip);
            }
        }
    }
    found.sort_by_key(|ip| !ip.is_private());
    found.into_iter().map(|ip| ip.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_and_link_local_are_not_offered() {
        assert!(!usable(Ipv4Addr::LOCALHOST));
        assert!(!usable(Ipv4Addr::new(169, 254, 1, 1)));
        assert!(usable(Ipv4Addr::new(192, 168, 1, 2)));
        for host in lan_hosts() {
            let ip: Ipv4Addr = host.parse().expect("ipv4");
            assert!(usable(ip));
        }
    }
}
