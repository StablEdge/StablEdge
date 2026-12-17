//! Skill 脚本的联网授权：申请 WFP lease；拿不到时按策略报错或降级为断网。
//!
//! 只有「助手没就绪」这一类（服务未安装、版本过旧、调试构建没开前台助手）才可能降级；
//! 其余 WFP 安装失败一律报错（fail closed）。

use super::windows_wfp::NetworkLease;
use super::{LeaseUnavailable, NetworkPolicy, SandboxError};

/// 降级时写在 stderr 最前面的提示前缀，后接下面的原因短码；不含路径。
const OFFLINE_NOTICE_PREFIX: &str = "[stabledge] SANDBOX_NETWORK_OFFLINE: ";
const REASON_HELPER_NOT_INSTALLED: &str = "WFP_HELPER_NOT_INSTALLED";
const REASON_HELPER_OUTDATED: &str = "WFP_HELPER_NEEDS_REPAIR";
const REASON_DEV_HELPER_DISABLED: &str = "WFP_DEV_HELPER_DISABLED";

/// 本次调用的联网结果：拿到 lease（脚本可联网），或断网运行（附降级原因短码，`Deny` 时为空）。
pub(super) enum NetworkGrant {
    /// lease 只靠 drop 撤掉过滤；同一 SID 的并发运行共用它（见 `windows_network_share`）。
    Online {
        lease: NetworkLease,
    },
    Offline(Option<&'static str>),
}

#[cfg(test)]
impl NetworkGrant {
    pub(super) fn is_online(&self) -> bool {
        matches!(self, Self::Online { .. })
    }

    /// 降级时给 stderr 加的一行提示；没有降级则为 `None`。
    pub(super) fn offline_notice(&self) -> Option<String> {
        match self {
            Self::Offline(reason) => offline_notice(*reason),
            Self::Online { .. } => None,
        }
    }
}

/// 降级原因短码对应的 stderr 提示行；没有原因（`Deny`）时为 `None`。
pub(super) fn offline_notice(reason: Option<&str>) -> Option<String> {
    reason.map(|reason| format!("{OFFLINE_NOTICE_PREFIX}{reason}\n"))
}

/// 助手没就绪、且策略允许降级时的原因短码；`None` 表示必须报错。
pub(super) fn degrade_reason(error: &SandboxError, policy: &NetworkPolicy) -> Option<&'static str> {
    match policy {
        NetworkPolicy::HttpsProxyAllowlist {
            on_lease_unavailable: LeaseUnavailable::RunOffline,
            ..
        } => offline_reason(error),
        _ => None,
    }
}

pub(super) async fn acquire(
    profile_name: &str,
    sid: &str,
    policy: &NetworkPolicy,
) -> Result<NetworkGrant, SandboxError> {
    let (proxy_port, on_lease_unavailable) = match policy {
        NetworkPolicy::Deny => return Ok(NetworkGrant::Offline(None)),
        NetworkPolicy::HttpsProxyAllowlist {
            proxy_port,
            on_lease_unavailable,
            ..
        } => (*proxy_port, *on_lease_unavailable),
    };
    match NetworkLease::acquire(profile_name, sid, proxy_port).await {
        Ok(lease) => Ok(NetworkGrant::Online { lease }),
        Err(error) => match (offline_reason(&error), on_lease_unavailable) {
            (Some(reason), LeaseUnavailable::RunOffline) => {
                tracing::warn!(reason, "skill script network unavailable; running offline");
                Ok(NetworkGrant::Offline(Some(reason)))
            }
            _ => Err(error),
        },
    }
}

/// 可以降级的错误及其原因短码；`None` 表示必须报错。
fn offline_reason(error: &SandboxError) -> Option<&'static str> {
    match error {
        SandboxError::NetworkSetupRequired if cfg!(debug_assertions) => {
            Some(REASON_DEV_HELPER_DISABLED)
        }
        SandboxError::NetworkSetupRequired => Some(REASON_HELPER_NOT_INSTALLED),
        SandboxError::NetworkHelperOutdated => Some(REASON_HELPER_OUTDATED),
        _ => None,
    }
}

/// 把降级提示放在 stderr 最前面，避免被输出截断吃掉。
pub(super) fn prepend_notice(stderr: &mut String, notice: Option<String>) {
    if let Some(notice) = notice {
        stderr.insert_str(0, &notice);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_helper_readiness_errors_may_degrade() {
        assert!(offline_reason(&SandboxError::NetworkSetupRequired).is_some());
        assert_eq!(
            offline_reason(&SandboxError::NetworkHelperOutdated),
            Some(REASON_HELPER_OUTDATED)
        );
        for error in [
            SandboxError::Unavailable,
            SandboxError::Setup,
            SandboxError::WfpSetupFailed {
                stage: "filter_add".into(),
                os_code: 5,
            },
        ] {
            assert_eq!(offline_reason(&error), None, "{error}");
        }
    }

    #[test]
    fn offline_notice_is_a_short_code_line_at_the_front_of_stderr() {
        let grant = NetworkGrant::Offline(Some(REASON_HELPER_NOT_INSTALLED));
        assert!(!grant.is_online());
        let mut stderr = String::from("boom");
        prepend_notice(&mut stderr, grant.offline_notice());
        assert_eq!(
            stderr,
            "[stabledge] SANDBOX_NETWORK_OFFLINE: WFP_HELPER_NOT_INSTALLED\nboom"
        );
        assert_eq!(NetworkGrant::Offline(None).offline_notice(), None);
    }
}
