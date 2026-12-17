//! 图形版窗口的宿主投影状态（齐5）：窗口经 `mobile_bridge_input` 送来整份 [`BridgeInput`] 与手机动作，
//! 这里按 mobileBridge.ts 的节奏（[`FLUSH_EVERY_MS`] 合并 flush、[`APPEND_EVERY_MS`] 增量 tick）调共用投影。
//!
//! 纯状态机：不读时钟、不发帧、不碰全局；时间由调用方以 Unix 毫秒传入，帧以 [`Outgoing`] 返回。
//! 在线设备由调用方从连接表读来（无序），这里按上线顺序记（同 headless `refresh_online`）；
//! `viewing` 由 open / close 动作维护，窗口送来的 `online` / `viewing` / `now` 一律以这里为准。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use super::{BridgeInput, BridgeState, Outgoing};

/// 状态变化合并推送的间隔（mobileBridge.ts `FLUSH_MS`）。
pub const FLUSH_EVERY_MS: i64 = 500;
/// 在跑对话的增量间隔（mobileBridge.ts `scheduleAppend` 的 200ms tick）。
pub const APPEND_EVERY_MS: i64 = 200;

/// 窗口转来的手机动作：对应 TS 桥里改投影状态的那几处（`sendSnapshot`、`handleOpen`、
/// `clearViewing`、`watched.set`、`resolvedByPhone.add`、`declinedByPhone.add`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeAction {
    /// 手机发了 `sync`：先 flush，再给这台发全量（刚上线的已经在投影时得过一份）。
    Snapshot {
        device_id: String,
    },
    /// 手机打开对话：记下在看哪条，回它整窗消息并开始跟踪。
    Open {
        device_id: String,
        conversation_id: String,
    },
    /// 手机关掉对话：只清这台正在看的那条。
    Close {
        device_id: String,
        conversation_id: String,
    },
    /// 从手机发消息 / 编辑 / 分叉后开始跟踪这条对话。
    Watch {
        conversation_id: String,
    },
    ResolvedByPhone {
        need_id: String,
    },
    DeclinedByPhone {
        need_id: String,
    },
    /// 窗口改回自己投影（`ts`，装桥时发一次）：丢掉宿主这份投影，调用方据此清掉 host_mode。
    Release,
}

impl BridgeAction {
    /// 动作针对的设备；调用方据此丢掉不是已配对设备的动作。
    pub fn device_id(&self) -> Option<&str> {
        match self {
            Self::Snapshot { device_id }
            | Self::Open { device_id, .. }
            | Self::Close { device_id, .. } => Some(device_id),
            Self::Watch { .. }
            | Self::ResolvedByPhone { .. }
            | Self::DeclinedByPhone { .. }
            | Self::Release => None,
        }
    }

    /// 这批动作里有没有 [`Self::Release`]。
    pub fn releases(actions: &[Self]) -> bool {
        actions.contains(&Self::Release)
    }
}

/// 一个窗口的投影：最近一份输入、投影基线与节奏时钟。
#[derive(Debug, Default)]
pub struct WindowProjection {
    last_seq: Option<u64>,
    input: BridgeInput,
    bridge: BridgeState,
    online: Vec<String>,
    viewing: HashMap<String, String>,
    /// 第一处未推出的变化（TS `scheduleFlush` 起定时器的时刻）。
    dirty_since: Option<i64>,
    appended: Option<i64>,
    /// phase / tail 被限流压住：到这个时刻再投一次。
    reschedule_at: Option<i64>,
    /// 上次告诉窗口的待处理项（窗口据此同步手机上打开的表单）。
    last_needs: Vec<Value>,
    /// 最近一份输入缺上一份段落、没收下（window_input.rs）：窗口要整份重送。
    incomplete: bool,
}

/// 在线设备按上线顺序：离线的去掉，新来的接在后面。
fn refresh_online(online: &mut Vec<String>, now: Vec<String>) {
    online.retain(|id| now.contains(id));
    for id in now {
        if !online.contains(&id) {
            online.push(id);
        }
    }
}

impl WindowProjection {
    /// 窗口的 seq 单调递增：旧的、重复的返回 false，调用方整份丢掉。
    pub fn accept(&mut self, seq: u64) -> bool {
        if self.last_seq.is_some_and(|last| seq <= last) {
            return false;
        }
        self.last_seq = Some(seq);
        true
    }

    /// 丢掉投影（基线、在线、在看、节奏时钟都回到初始），只留 seq：再接手时从头投。
    pub fn release(&mut self) {
        *self = Self {
            last_seq: self.last_seq,
            ..Self::default()
        };
    }

    /// 收下一份输入与动作：在线名单变了立即投影（新上线的各得一份快照），动作按顺序同步处理，
    /// 其余变化等 [`FLUSH_EVERY_MS`] 后由 [`Self::tick`] 合并推出。带 [`BridgeAction::Release`] 时只
    /// [`Self::release`]，输入与其余动作都不看。
    pub fn apply(
        &mut self,
        input: BridgeInput,
        online_now: Vec<String>,
        actions: Vec<BridgeAction>,
        now_ms: i64,
    ) -> Vec<Outgoing> {
        if BridgeAction::releases(&actions) {
            self.release();
            return Vec::new();
        }
        let before = self.online.clone();
        refresh_online(&mut self.online, online_now);
        let online = &self.online;
        self.viewing.retain(|device, _| online.contains(device));
        self.take_input(input);
        self.dirty_since.get_or_insert(now_ms);
        let mut out = Vec::new();
        if self.online != before {
            out.extend(self.project_now(now_ms));
        }
        for action in actions {
            out.extend(self.act(action, &before, now_ms));
        }
        out
    }

    fn act(&mut self, action: BridgeAction, before: &[String], now_ms: i64) -> Vec<Outgoing> {
        match action {
            BridgeAction::Snapshot { device_id } => {
                let known = before.contains(&device_id);
                let mut out = self.project_now(now_ms);
                if known || !self.online.contains(&device_id) {
                    let frame = super::snapshot(&mut self.bridge, &self.input);
                    out.push(Outgoing {
                        device: Some(device_id),
                        frame,
                    });
                }
                out
            }
            BridgeAction::Open {
                device_id,
                conversation_id,
            } => {
                self.viewing
                    .insert(device_id.clone(), conversation_id.clone());
                self.sync_input(now_ms);
                let frame =
                    super::conversation_messages(&mut self.bridge, &self.input, &conversation_id);
                let to = |frame| Outgoing {
                    device: Some(device_id),
                    frame,
                };
                frame.map(to).into_iter().collect()
            }
            BridgeAction::Close {
                device_id,
                conversation_id,
            } => {
                if self
                    .viewing
                    .get(&device_id)
                    .is_some_and(|id| *id == conversation_id)
                {
                    self.viewing.remove(&device_id);
                }
                self.sync_input(now_ms);
                Vec::new()
            }
            BridgeAction::Watch { conversation_id } => {
                super::watch(&mut self.bridge, &conversation_id);
                Vec::new()
            }
            BridgeAction::ResolvedByPhone { need_id } => {
                super::mark_resolved_by_phone(&mut self.bridge, &need_id);
                Vec::new()
            }
            BridgeAction::DeclinedByPhone { need_id } => {
                super::mark_declined_by_phone(&mut self.bridge, &need_id);
                Vec::new()
            }
            // `apply` 已先处理。
            BridgeAction::Release => Vec::new(),
        }
    }

    /// 到点的推送：合并 flush、限流重投、限时卡到点优先；否则在跑时出增量。没人在线什么也不做。
    pub fn tick(&mut self, now_ms: i64) -> Vec<Outgoing> {
        if self.online.is_empty() {
            return Vec::new();
        }
        if self.project_due(now_ms) {
            return self.project_now(now_ms);
        }
        let append_due = self
            .appended
            .is_none_or(|at| at + APPEND_EVERY_MS <= now_ms);
        if self.busy() && append_due {
            self.appended = Some(now_ms);
            self.sync_input(now_ms);
            return super::append_tick(&mut self.bridge, &self.input);
        }
        Vec::new()
    }

    /// 下一次 [`Self::tick`] 有事可做的时刻（不早于 `now_ms`）；没人在线或无事可做为 `None`。
    pub fn next_wake_ms(&self, now_ms: i64) -> Option<i64> {
        if self.online.is_empty() {
            return None;
        }
        let deadline = super::next_deadline(&self.bridge, now_ms).map(|at| at.ceil() as i64);
        let next_append = self.appended.map_or(now_ms, |at| at + APPEND_EVERY_MS);
        let append = self.busy().then_some(next_append);
        let flush = self.dirty_since.map(|at| at + FLUSH_EVERY_MS);
        let wake = [flush, self.reschedule_at, deadline, append]
            .into_iter()
            .flatten()
            .min()?;
        Some(wake.max(now_ms))
    }

    /// 推给手机的待处理项变了：返回最新一份（窗口据此同步手机表单），没变为 `None`。
    pub fn take_needs_changed(&mut self) -> Option<Vec<Value>> {
        let needs: Vec<Value> = self
            .bridge
            .needs()
            .iter()
            .map(|need| need.json.clone())
            .collect();
        if needs == self.last_needs {
            return None;
        }
        self.last_needs.clone_from(&needs);
        Some(needs)
    }

    fn project_due(&self, now_ms: i64) -> bool {
        let dirty = self
            .dirty_since
            .is_some_and(|at| at + FLUSH_EVERY_MS <= now_ms);
        let rescheduled = self.reschedule_at.is_some_and(|at| at <= now_ms);
        let deadline = super::next_deadline(&self.bridge, now_ms);
        let expired = deadline.is_some_and(|at| at <= now_ms as f64);
        dirty || rescheduled || expired
    }

    fn project_now(&mut self, now_ms: i64) -> Vec<Outgoing> {
        self.sync_input(now_ms);
        let out = super::project(&mut self.bridge, &self.input);
        self.dirty_since = None;
        let again = super::take_reschedule(&mut self.bridge);
        self.reschedule_at = again.then_some(now_ms + FLUSH_EVERY_MS);
        out
    }

    fn busy(&self) -> bool {
        let threads = &self.input.threads;
        threads.iter().any(|t| t.streaming || t.mode_transitioning)
    }

    fn sync_input(&mut self, now_ms: i64) {
        self.input.now = now_ms;
        self.input.online.clone_from(&self.online);
        self.input.viewing.clone_from(&self.viewing);
    }
}

#[path = "window_input.rs"]
mod merge;

#[cfg(test)]
#[path = "window_state_tests.rs"]
mod tests;
