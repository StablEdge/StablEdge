//! 同一 SID 的并发运行共用一份 WFP 联网租约（仅 Windows）。
//!
//! 助手按 SID 装过滤：放行该 SID 到回环（127.0.0.1 / ::1）的任意 TCP 端口、阻断其余出站，drop 时按
//! SID 撤掉。身份固定后同一工作区的运行共用 SID，所以：
//!
//! - 都要联网：第一个申请租约，后来的加入；最后一个离开才 drop 租约（先走的不会撤掉别人的过滤）。
//! - 都断网：互不相干。
//! - 一个联网、一个断网：断网运行会在租约存续期间连得上回环（本机代理），破坏它的断网承诺，
//!   返回 `NetworkModeConflict`（可重试），由 Sidecar 稍后重试。
//! - 助手明显没就绪且策略允许降级：联网请求先降级成断网再决定，与同 SID 的断网运行不冲突。
//!
//! 同一 SID 的决定与申请在一把异步锁里串行（申请中途后来者排队等，不重复申请）；计数表本身的
//! 同步锁只持一瞬，离开（同步 drop）只需要它。

use super::windows_network::{acquire, degrade_reason, offline_notice, NetworkGrant};
use super::windows_wfp::{dev_foreground_enabled, service_installed, NetworkLease};
use super::{NetworkPolicy, SandboxError};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Want {
    Online,
    Offline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Decision {
    JoinOnline,
    JoinOffline,
    Acquire,
    Conflict,
}

/// 纯决定：`online` / `offline` 是同一 SID 正在运行的联网 / 断网运行数。
pub(super) fn decide(online: usize, offline: usize, want: Want) -> Decision {
    match want {
        Want::Online if offline > 0 => Decision::Conflict,
        Want::Online if online > 0 => Decision::JoinOnline,
        Want::Online => Decision::Acquire,
        Want::Offline if online > 0 => Decision::Conflict,
        Want::Offline => Decision::JoinOffline,
    }
}

#[derive(Default)]
struct Slot {
    online: usize,
    offline: usize,
    lease: Option<NetworkLease>,
    gate: Arc<tokio::sync::Mutex<()>>,
}

/// 按 SID 的计数槽；只增不删（个数等于用过的工作区数），免得删槽时两个申请者各拿一把锁。
static SLOTS: Mutex<Option<HashMap<String, Slot>>> = Mutex::new(None);

fn slots() -> MutexGuard<'static, Option<HashMap<String, Slot>>> {
    SLOTS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn with_slot<T>(sid: &str, job: impl FnOnce(&mut Slot) -> T) -> T {
    let mut guard = slots();
    job(guard
        .get_or_insert_with(HashMap::new)
        .entry(sid.to_owned())
        .or_default())
}

/// 本次运行在共享租约里的位置；drop 时离开，最后一个联网运行离开才撤过滤。
pub(super) struct SharedNetwork {
    sid: String,
    online: bool,
    reason: Option<&'static str>,
}

impl SharedNetwork {
    pub(super) fn is_online(&self) -> bool {
        self.online
    }

    pub(super) fn offline_notice(&self) -> Option<String> {
        offline_notice(self.reason)
    }
}

impl Drop for SharedNetwork {
    fn drop(&mut self) {
        let online = self.online;
        let lease = with_slot(&self.sid, |slot| {
            if online {
                slot.online = slot.online.saturating_sub(1);
                if slot.online == 0 {
                    return slot.lease.take();
                }
            } else {
                slot.offline = slot.offline.saturating_sub(1);
            }
            None
        });
        // 撤过滤可能要和助手通信，放在计数锁外。
        drop(lease);
    }
}

/// 不用真去申请就能看出助手没就绪（调试构建没开前台助手、发布构建没装服务）：先决定降级，
/// 免得一个注定要降级的联网请求与同 SID 的断网运行冲突。
fn helper_unready() -> Option<SandboxError> {
    let ready = if cfg!(debug_assertions) {
        dev_foreground_enabled()
    } else {
        service_installed()
    };
    (!ready).then_some(SandboxError::NetworkSetupRequired)
}

pub(super) async fn join(
    profile_name: &str,
    sid: &str,
    policy: &NetworkPolicy,
) -> Result<SharedNetwork, SandboxError> {
    let mut want = match policy {
        NetworkPolicy::Deny => Want::Offline,
        NetworkPolicy::HttpsProxyAllowlist { .. } => Want::Online,
    };
    let mut reason = None;
    if want == Want::Online {
        if let Some(error) = helper_unready() {
            reason = Some(degrade_reason(&error, policy).ok_or(error)?);
            want = Want::Offline;
        }
    }
    let gate = with_slot(sid, |slot| slot.gate.clone());
    let _serial = gate.lock().await;
    let decision = with_slot(sid, |slot| {
        let decision = decide(slot.online, slot.offline, want);
        match decision {
            Decision::JoinOnline => slot.online += 1,
            Decision::JoinOffline => slot.offline += 1,
            Decision::Acquire | Decision::Conflict => {}
        }
        decision
    });
    let member = |online, reason| SharedNetwork {
        sid: sid.to_owned(),
        online,
        reason,
    };
    match decision {
        Decision::Conflict => Err(SandboxError::NetworkModeConflict),
        Decision::JoinOnline => Ok(member(true, None)),
        Decision::JoinOffline => Ok(member(false, reason)),
        Decision::Acquire => match acquire(profile_name, sid, policy).await? {
            NetworkGrant::Online { lease } => {
                with_slot(sid, |slot| {
                    slot.online += 1;
                    slot.lease = Some(lease);
                });
                Ok(member(true, None))
            }
            // 申请时才发现要降级（例如助手版本过旧）：持着串行锁、没有联网运行，断网加入不冲突。
            NetworkGrant::Offline(degraded) => {
                with_slot(sid, |slot| slot.offline += 1);
                Ok(member(false, degraded))
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn online_runs_share_and_mixed_modes_conflict() {
        assert_eq!(decide(0, 0, Want::Online), Decision::Acquire);
        assert_eq!(decide(1, 0, Want::Online), Decision::JoinOnline);
        assert_eq!(decide(0, 0, Want::Offline), Decision::JoinOffline);
        assert_eq!(decide(0, 2, Want::Offline), Decision::JoinOffline);
        assert_eq!(decide(0, 1, Want::Online), Decision::Conflict);
        assert_eq!(decide(1, 0, Want::Offline), Decision::Conflict);
    }

    #[tokio::test]
    async fn offline_members_count_and_leave_cleanly() {
        const SID: &str = "S-1-15-2-share-test";
        let first = join("p", SID, &NetworkPolicy::Deny).await.unwrap();
        let second = join("p", SID, &NetworkPolicy::Deny).await.unwrap();
        assert!(!first.is_online() && first.offline_notice().is_none());
        assert_eq!(with_slot(SID, |slot| slot.offline), 2);
        drop(first);
        drop(second);
        assert_eq!(with_slot(SID, |slot| (slot.online, slot.offline)), (0, 0));
    }
}
