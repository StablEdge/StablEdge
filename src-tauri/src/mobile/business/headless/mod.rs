//! 纯终端宿主（`stabledge-host`）的业务层：手机发来的业务帧在宿主里按图形版前端
//! `src/features/mobile-companion/` 同一套规则处理，对话状态也由宿主自己推给手机。
//!
//! - 入站：[`HeadlessFrames::deliver`] 把帧交给 [`router`]，处理完经 [`ack`] 回执（同 `mobile_ack`）；
//! - 出站：[`flush`] 后台循环按在线设备读库、叠上在跑的这一轮（[`live`]），调共用投影
//!   `super::view` 算出 snapshot / delta / need / messages / append 再推（同 `mobile_push`）；
//! - 起一轮、审批、回答、模型、能力、续跑都转到终端桥的宿主入口 `crate::tui_bridge::host_api`，
//!   与终端 `turn.send` 同一条路（配额、凭据、落库、占位一致）。
//!
//! 知识库（[`kb`]）、云盘下载（[`kb_download`]）、编辑重发（[`edit`]）、删项目 / 转联调组
//! （[`project_manage`]）与图形版同一套规则；侧栏分组帧（`folder.*`、`conversation.move`）在登记点
//! 就交给 `business/organize.rs`，投影里的分组从 user.db 读、随 `folders_changed` 刷新（[`folders`]）。
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Once};
use std::time::Duration;

use tokio::sync::{Mutex, MutexGuard, Notify};

use super::super::events::MobileInboundPayload;
use super::super::protocol::Frame;
use super::view::BridgeState;
use super::BusinessFrames;

pub(super) mod ack;
mod attach;
mod caches;
mod capability;
mod compose;
mod edit;
mod extras;
mod flush;
mod folders;
mod fork;
mod inputs;
mod kb;
mod kb_download;
mod live;
mod live_hitl;
mod manage;
mod needs;
mod paged;
mod preview;
mod project_manage;
mod queue;
mod resume;
mod router;
mod send;
mod setting;

pub(crate) use live_hitl::{settled as hitl_settled, HitlSettled};

/// 去重：最近多少条 `client_msg_id`（mobileBridge.ts `SEEN_MESSAGE_LIMIT`）。
const SEEN_MESSAGE_LIMIT: usize = 200;

/// 业务层的进程内状态（mobileBridge.ts 的 `bridge` 加各子模块的模块级状态）。
#[derive(Default)]
pub(super) struct Core {
    pub(super) bridge: BridgeState,
    /// 在线设备，按上线顺序（`SERVICE.online_ids()` 无序，这里自己记）。
    pub(super) online: Vec<String>,
    /// device_id → 正打开着的对话（bridgeThinking.ts `viewing`）。
    pub(super) viewing: HashMap<String, String>,
    /// 附件存放路径 → 字节数（messageAttachments.ts `knownSizes`）。
    pub(super) sizes: HashMap<String, u64>,
    /// client_msg_id → 落到的对话；重发直接回同一结果。
    sent: VecDeque<(String, String)>,
    /// 手机给这条对话点亮的插件（终端没有按对话的插件开关，只记在本进程）。
    pub(super) plugins: HashMap<String, Vec<String>>,
    /// 手机打开过 / 从手机发过的对话：读更长的尾部。
    pub(super) opened: Vec<String>,
    caches: caches::Caches,
    queue: queue::Queues,
    /// 有人改了状态：下一拍立即投影，不等 500ms。
    pub(super) dirty: bool,
    /// 分页打开着的对话（§6.26）。
    paged: paged::Paged,
}

impl Core {
    pub(super) fn sent_thread(&self, client_id: &str) -> Option<String> {
        self.sent
            .iter()
            .find(|(id, _)| id == client_id)
            .map(|(_, thread)| thread.clone())
    }

    pub(super) fn remember_sent(&mut self, client_id: &str, thread_id: &str) {
        self.forget_sent(client_id);
        self.sent
            .push_back((client_id.to_owned(), thread_id.to_owned()));
        while self.sent.len() > SEEN_MESSAGE_LIMIT {
            self.sent.pop_front();
        }
    }

    pub(super) fn forget_sent(&mut self, client_id: &str) {
        self.sent.retain(|(id, _)| id != client_id);
    }

    /// 开始跟踪这条对话的消息（TS `bridge.watched.set(threadId, "")`）并排一次推送。
    pub(super) fn watch(&mut self, thread_id: &str) {
        super::view::watch(&mut self.bridge, thread_id);
        self.open(thread_id);
        self.dirty = true;
    }

    pub(super) fn open(&mut self, thread_id: &str) {
        if !self.opened.iter().any(|id| id == thread_id) {
            self.opened.push(thread_id.to_owned());
        }
    }
}

static CORE: LazyLock<Mutex<Core>> = LazyLock::new(|| Mutex::new(Core::default()));
static WAKE: Notify = Notify::const_new();
static STARTED: Once = Once::new();

pub(super) async fn core() -> MutexGuard<'static, Core> {
    CORE.lock().await
}

/// 状态变了：让推送循环马上跑一拍（TS `scheduleFlush`）。
pub(super) fn kick() {
    WAKE.notify_one();
}

/// 等下一拍：有人 [`kick`] 就提前醒来并返回 true。
pub(super) async fn woken(wait: Duration) -> bool {
    tokio::time::timeout(wait, WAKE.notified()).await.is_ok()
}

/// 起后台：在跑轮次与分组变化的订阅、推送循环。只起一次；登记处理方时就起，手机一上线就有快照。
pub(super) fn start() {
    STARTED.call_once(|| {
        live::start();
        folders::watch();
        crate::runtime::spawn_background(flush::run());
    });
}

/// 纯终端宿主的业务帧处理方。
pub(super) struct HeadlessFrames;

impl BusinessFrames for HeadlessFrames {
    fn is_window(&self) -> bool {
        false
    }

    fn deliver(&self, payload: MobileInboundPayload) -> Option<Frame> {
        start();
        crate::runtime::spawn_background(router::handle(payload));
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sent_ids_are_bounded_and_deduplicated() {
        let mut core = Core::default();
        for index in 0..(SEEN_MESSAGE_LIMIT + 5) {
            core.remember_sent(&format!("c{index}"), "t1");
        }
        assert_eq!(core.sent.len(), SEEN_MESSAGE_LIMIT);
        assert_eq!(core.sent_thread("c0"), None);
        core.remember_sent("c10", "t2");
        assert_eq!(core.sent_thread("c10").as_deref(), Some("t2"));
        assert_eq!(core.sent.len(), SEEN_MESSAGE_LIMIT);
        core.forget_sent("c10");
        assert_eq!(core.sent_thread("c10"), None);
    }

    #[test]
    fn headless_handler_is_not_a_window() {
        assert!(!HeadlessFrames.is_window());
    }
}
