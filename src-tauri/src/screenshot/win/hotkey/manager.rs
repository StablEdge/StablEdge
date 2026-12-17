//! 全局快捷键的注册状态机（纯逻辑，系统调用经 [`HotkeyBackend`] 注入，单测用假后端）。
//!
//! - 按账号注册：[`HotkeyManager::apply`] 换账号或换键才重注册，同一账号同一个键重复 apply 不动；
//! - 改键分两步：[`HotkeyManager::prepare`] 先注册新键（失败时旧键原样不动），调用方落库成功后
//!   [`HotkeyManager::commit`] 再注销旧键，落库失败 [`HotkeyManager::rollback`] 注销新键；
//! - 录制改键时 [`HotkeyManager::suspend`] 注销当前键，[`HotkeyManager::resume`] 重新注册；
//!   暂停期间改键只试注册一下（注册后立刻注销）判断冲突，恢复时才真正注册。
//!
//! 新旧键同时在册的那一刻要用两个不同的系统 id，所以在两个 id 之间轮换。

use super::accelerator::{self, Accelerator};
use crate::screenshot::types::ScreenshotHotkeyState as HotkeyState;

/// 系统注册失败的原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RegisterError {
    /// 已被其他程序占用。
    Conflict,
    /// 其他失败；内容只进日志。
    Failed(String),
    /// 快捷键不合规则（只在 [`HotkeyManager::prepare`] 收到坏值时出现）。
    Invalid,
}

/// 系统快捷键注册接口。实现必须在同一条线程上注册和注销。
pub(crate) trait HotkeyBackend {
    fn register(&mut self, id: i32, chord: Accelerator) -> Result<(), RegisterError>;
    fn unregister(&mut self, id: i32);
}

const FIRST_ID: i32 = 1;
const SECOND_ID: i32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Slot {
    id: i32,
    chord: Accelerator,
}

/// 已注册（或已试过）但还没生效的新键。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Prepared {
    hotkey: String,
    chord: Option<Accelerator>,
    /// 新注册的系统 id；与当前键相同、不用快捷键、暂停中只试过时为 `None`。
    slot: Option<Slot>,
}

pub(crate) struct HotkeyManager<B: HotkeyBackend> {
    backend: B,
    /// 当前按哪个账号注册（`None` = 未登录）。
    account: Option<String>,
    /// 当前账号要用的快捷键（库里的值，`""` = 不用）。
    hotkey: String,
    /// 正在系统里登记着的键。
    live: Option<Slot>,
    state: HotkeyState,
    suspended: bool,
    /// 每次暂停加一；自动恢复的定时器带着它，过期的定时器不生效。
    generation: u64,
    pending: Option<Prepared>,
}

impl<B: HotkeyBackend> HotkeyManager<B> {
    pub(crate) fn new(backend: B) -> Self {
        Self {
            backend,
            account: None,
            hotkey: String::new(),
            live: None,
            state: HotkeyState::Disabled,
            suspended: false,
            generation: 0,
            pending: None,
        }
    }

    pub(crate) fn hotkey(&self) -> &str {
        &self.hotkey
    }

    pub(crate) fn state(&self) -> HotkeyState {
        self.state
    }

    /// 系统发来的快捷键消息是不是当前这个键（改键过渡期旧 id 的消息不算）。
    pub(crate) fn is_live(&self, id: i32) -> bool {
        self.live.is_some_and(|slot| slot.id == id)
    }

    #[cfg(test)]
    pub(crate) fn backend(&self) -> &B {
        &self.backend
    }

    /// 按账号的快捷键注册；返回状态是否可能变了（调用方据此广播）。
    /// 同一账号、同一个键、上次已经成功（或本来就不用）时什么都不做。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn apply(&mut self, account: &str, hotkey: &str) -> bool {
        let settled = matches!(
            self.state,
            HotkeyState::Registered | HotkeyState::Disabled | HotkeyState::Suspended
        );
        if self.account.as_deref() == Some(account) && self.hotkey == hotkey && settled {
            return false;
        }
        self.rollback();
        self.release_live();
        self.account = Some(account.to_owned());
        self.hotkey = hotkey.to_owned();
        self.register_desired();
        true
    }

    /// 退出登录：注销，回到不用快捷键。
    pub(crate) fn clear(&mut self) -> bool {
        let changed = self.account.is_some() || self.live.is_some();
        self.rollback();
        self.release_live();
        self.account = None;
        self.hotkey.clear();
        self.state = HotkeyState::Disabled;
        changed
    }

    /// 改键第一步：先注册新键。失败时当前键与状态都不变。
    pub(crate) fn prepare(&mut self, hotkey: &str) -> Result<(), RegisterError> {
        self.rollback();
        let chord = accelerator::parse(hotkey).map_err(|_| RegisterError::Invalid)?;
        let normalized = accelerator::format(chord);
        let slot = match chord {
            None => None,
            Some(chord) if self.live.is_some_and(|live| live.chord == chord) => None,
            Some(chord) => {
                let id = self.spare_id();
                self.backend.register(id, chord)?;
                if self.suspended {
                    self.backend.unregister(id);
                    None
                } else {
                    Some(Slot { id, chord })
                }
            }
        };
        self.pending = Some(Prepared {
            hotkey: normalized,
            chord,
            slot,
        });
        Ok(())
    }

    /// 改键第二步（已落库）：新键生效，注销旧键。
    pub(crate) fn commit(&mut self) {
        let Some(prepared) = self.pending.take() else {
            return;
        };
        self.hotkey = prepared.hotkey;
        match (prepared.slot, prepared.chord) {
            (Some(slot), _) => {
                self.release_live();
                self.live = Some(slot);
                self.state = HotkeyState::Registered;
            }
            (None, None) => {
                self.release_live();
                self.state = HotkeyState::Disabled;
            }
            (None, Some(_)) if self.suspended => self.state = HotkeyState::Suspended,
            (None, Some(_)) => self.state = HotkeyState::Registered,
        }
    }

    /// 落库失败：撤掉刚注册的新键，当前键不变。
    pub(crate) fn rollback(&mut self) {
        if let Some(slot) = self.pending.take().and_then(|prepared| prepared.slot) {
            self.backend.unregister(slot.id);
        }
    }

    /// 暂停（录制改键期间）；返回本次暂停的代号，自动恢复时带回来。
    pub(crate) fn suspend(&mut self) -> u64 {
        self.generation += 1;
        if !self.suspended {
            self.suspended = true;
            self.rollback();
            self.release_live();
            if matches!(accelerator::parse(&self.hotkey), Ok(Some(_))) {
                self.state = HotkeyState::Suspended;
            }
        }
        self.generation
    }

    /// 恢复。`generation` 给了且不是最近一次暂停的代号时不动（过期的自动恢复）。
    /// 返回状态是否可能变了。
    pub(crate) fn resume(&mut self, generation: Option<u64>) -> bool {
        if generation.is_some_and(|g| g != self.generation) || !self.suspended {
            return false;
        }
        self.suspended = false;
        self.register_desired();
        true
    }

    fn spare_id(&self) -> i32 {
        match self.live {
            Some(Slot { id: FIRST_ID, .. }) => SECOND_ID,
            _ => FIRST_ID,
        }
    }

    fn release_live(&mut self) {
        if let Some(slot) = self.live.take() {
            self.backend.unregister(slot.id);
        }
    }

    /// 按 `self.hotkey` 注册（调用前当前键已注销）。
    fn register_desired(&mut self) {
        self.state = match accelerator::parse(&self.hotkey) {
            Err(_) => HotkeyState::Invalid,
            Ok(None) => HotkeyState::Disabled,
            Ok(Some(_)) if self.suspended => HotkeyState::Suspended,
            Ok(Some(chord)) => {
                let id = self.spare_id();
                match self.backend.register(id, chord) {
                    Ok(()) => {
                        self.live = Some(Slot { id, chord });
                        HotkeyState::Registered
                    }
                    Err(RegisterError::Conflict) => HotkeyState::Conflict,
                    Err(RegisterError::Invalid) => HotkeyState::Invalid,
                    Err(RegisterError::Failed(reason)) => {
                        tracing::warn!(%reason, "screenshot hotkey register failed");
                        HotkeyState::Failed
                    }
                }
            }
        };
    }
}

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;
