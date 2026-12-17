//! 纯终端宿主的网络恢复看守（plan-c-t1a D2）。图形版由前端 `online` 事件调 `sync_reconnect`，
//! 这里没有前端，自己看。
//!
//! 统一同步已激活、推送链路 `Unavailable` 时，每 [`PROBE_EVERY`] 对 UB 主机做一次 [`PROBE_TIMEOUT`]
//! 超时的 TCP 连接探测；探测从失败变成功（网络恢复）时调 `sync::reconnect::run`，和图形版 `online`
//! 同一条路。推送在线 / 同步未激活时不探测、状态复位。只在纯终端宿主里起，不会和前端重复；
//! `push::restart` 自己还有 5 s 节流。不加依赖（不用 iphlpapi 的网络变化通知）。

use std::time::Duration;

use crate::credentials::LeaseRequest;

const PROBE_EVERY: Duration = Duration::from_secs(10);
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// `AppState` 就绪后拉起（常驻后台任务，随进程退出）。
pub(super) fn spawn() {
    crate::runtime::spawn_background(async move {
        let mut edge = Edge::default();
        loop {
            tokio::time::sleep(PROBE_EVERY).await;
            let probe = if needs_probe() {
                Some(probe_ub().await)
            } else {
                None
            };
            if edge.observe(probe) {
                tracing::info!(
                    target: super::super::constants::HOST_LOG_TARGET,
                    "network back while sync push unavailable: reconnecting"
                );
                crate::team_sync::reconnect(crate::host::app_state()).await;
            }
        }
    });
}

/// 探测结果的边沿：上一次失败、这一次成功才算恢复。
#[derive(Default)]
struct Edge {
    last_failed: bool,
}

impl Edge {
    /// `None` 表示这一轮不探测（推送在线 / 同步未激活），状态复位。返回是否刚恢复。
    fn observe(&mut self, probe: Option<bool>) -> bool {
        let Some(ok) = probe else {
            self.last_failed = false;
            return false;
        };
        let recovered = ok && self.last_failed;
        self.last_failed = !ok;
        recovered
    }
}

fn needs_probe() -> bool {
    crate::team_sync::needs_reconnect_probe()
}

/// 连得上 UB 主机吗。拿不到租约（没登录、续期失败）、地址解析不了都算连不上。
async fn probe_ub() -> bool {
    let Some(state) = crate::host::try_app_state() else {
        return false;
    };
    let Ok(lease) = state
        .credential_broker
        .ensure_lease(LeaseRequest::default())
        .await
    else {
        return false;
    };
    let Some((host, port)) = host_port(&lease.backend_url) else {
        return false;
    };
    let connect = tokio::net::TcpStream::connect((host.as_str(), port));
    matches!(
        tokio::time::timeout(PROBE_TIMEOUT, connect).await,
        Ok(Ok(_))
    )
}

/// 后端地址 → (主机, 端口)；没写端口按协议默认。
fn host_port(url: &str) -> Option<(String, u16)> {
    let url = reqwest::Url::parse(url.trim()).ok()?;
    Some((url.host_str()?.to_owned(), url.port_or_known_default()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_failure_then_success_counts_as_recovery() {
        let mut edge = Edge::default();
        assert!(!edge.observe(Some(true)));
        assert!(!edge.observe(Some(false)));
        assert!(!edge.observe(Some(false)));
        assert!(edge.observe(Some(true)));
        assert!(!edge.observe(Some(true)));
        // 不探测的一轮把状态复位：之前的失败不再算。
        assert!(!edge.observe(Some(false)));
        assert!(!edge.observe(None));
        assert!(!edge.observe(Some(true)));
    }

    #[test]
    fn host_port_uses_scheme_default() {
        assert_eq!(
            host_port("https://ub.example.test/api"),
            Some(("ub.example.test".into(), 443))
        );
        assert_eq!(
            host_port(" http://10.0.0.2:8080 "),
            Some(("10.0.0.2".into(), 8080))
        );
        assert_eq!(host_port("not a url"), None);
    }
}
