//! Security Gateway 端口挑选。
//!
//! 网关需要三个**两两不同**的 loopback 端口：主路由表、插件 iframe 资产、HTML 脚本
//! 预览各占一个（隔离理由见 [`GatewayPorts`]）。`portpicker` 每次独立随机，理论上可能
//! 连续两次给同一端口，[`pick_port_excluding`] 显式排除。

use crate::security::server::GatewayPorts;
use crate::sidecar::SidecarStartError;

pub(super) const SECURITY_PORT_PICK_ATTEMPTS: usize = 20;

pub(super) fn pick_gateway_ports() -> Result<GatewayPorts, SidecarStartError> {
    let gateway = pick_port_excluding(&[])?;
    let plugin_ui = pick_port_excluding(&[gateway])?;
    let html_preview = pick_port_excluding(&[gateway, plugin_ui])?;
    Ok(GatewayPorts {
        gateway,
        plugin_ui,
        html_preview,
    })
}

fn pick_port_excluding(taken: &[u16]) -> Result<u16, SidecarStartError> {
    for _ in 0..SECURITY_PORT_PICK_ATTEMPTS {
        if let Some(port) = portpicker::pick_unused_port() {
            if !taken.contains(&port) {
                return Ok(port);
            }
        }
    }
    Err(SidecarStartError::security_port_exhausted(format!(
        "No available port for security gateway after {SECURITY_PORT_PICK_ATTEMPTS} attempts"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn security_port_pick_attempts_lock_value() {
        assert_eq!(SECURITY_PORT_PICK_ATTEMPTS, 20);
    }

    #[test]
    fn pick_port_succeeds_on_normal_system() {
        let port = pick_port_excluding(&[]).expect("should pick a port on normal system");
        assert!(port > 0);
    }

    /// 插件 UI 与主路由表必须落在不同端口，否则 iframe CSP `connect-src 'self'`
    /// 会把 `/secure/*` 暴露给插件 JS。
    #[test]
    fn gateway_ports_are_distinct() {
        let ports = pick_gateway_ports().expect("should pick three ports on normal system");
        assert!(ports.gateway > 0 && ports.plugin_ui > 0 && ports.html_preview > 0);
        assert_ne!(ports.gateway, ports.plugin_ui);
        assert_ne!(ports.gateway, ports.html_preview);
        assert_ne!(ports.plugin_ui, ports.html_preview);
    }

    #[test]
    fn pick_port_excluding_never_returns_taken_port() {
        let first = pick_port_excluding(&[]).expect("first port");
        for _ in 0..8 {
            let next = pick_port_excluding(&[first]).expect("second port");
            assert_ne!(next, first);
        }
    }
}
