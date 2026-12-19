//! 主循环（设计稿 §12.3）：一个通道收键盘、宿主应答、宿主推送和启动进展；收到东西只改状态、标脏，按需 tick，每秒最多画 30 帧，空闲时不画。

// 跟随登录态、`/logout`：只有团队版有（StablEdge Me 没有账号，me-strip [strip]）。
#[cfg(not(feature = "me"))]
mod auth_follow;
mod call;
mod focus;
mod focus_events;
mod focus_keys;
mod frame;
mod harness;
pub(crate) mod history_paging;
mod keys;
mod mobile;
mod mode;
mod oauth;
#[cfg(test)]
mod old_gui_tests;
mod overlay;
mod plan;
mod reconnect;
mod redraw;
mod screens;
mod scroll;
mod sidebar;
mod sync;
mod turn;
pub(crate) mod ui_prefs;

pub use mode::{ModePicker, ModeState};
pub use overlay::Overlay;
pub use plan::PlanUi;
pub use sidebar::{sidebar_visible, SidebarState};

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use ratatui::layout::Size;

use crate::bridge::{Bridge, Fallback};
use crate::editor::Editor;
use crate::hitl::Prompt;
use crate::msg::{Msg, Phase, RemoteError};
use crate::term::Term;
use crate::theme::{logo::SmallState, Theme};
use crate::transcript::{Block, Transcript};

/// 计时、冷却倒计时每秒刷新。
const SECOND: Duration = Duration::from_secs(1);
/// 一次性提示（「再按一次 Ctrl+C 退出」）显示多久。
pub const FLASH_FOR: Duration = Duration::from_millis(1500);

pub struct ThreadRef {
    pub id: String,
    pub title: String,
    pub workspace: Option<String>,
}

/// 启动屏状态。
pub struct Splash {
    pub phase: Phase,
    pub started: Instant,
    pub failed: Option<String>,
}

pub enum Screen {
    Splash(Splash),
    /// 登录页（只有团队版有）。装箱：表单比别的画面大得多，不装箱每个 `Screen` 都按它占地方
    /// （clippy large_enum_variant）。
    #[cfg(not(feature = "me"))]
    Login(Box<crate::team_gate::LoginForm>),
    Chat,
    /// 旧版图形版在跑、终端版连不上也不能自己起宿主：说明怎么办，按任意键退出。（和老式控制台的「兼容显示」`RenderProfile::legacy` 无关。）
    OldGui,
}

/// 正在跑的一轮。
pub struct Turn {
    pub stream_id: String,
    pub started: Instant,
    pub tools: usize,
    pub aborting: bool,
    /// 这一轮按什么模式发的；流里见没见 `harness_plan`（Complex 回落判定）。
    pub mode: crate::mode::Mode,
    pub saw_harness_plan: bool,
    /// 流里已经来过 `error` 帧并显示了：轮末 `turn_end.error` 是同一件事，不再叠一个原文框。
    pub saw_error: bool,
}

impl Turn {
    /// 刚开始的一轮。两处起轮（`turn.send` 应答、专注 runner 自发）都走这里，加字段不会漏。
    pub fn new(stream_id: String, mode: crate::mode::Mode) -> Self {
        Self {
            stream_id,
            started: Instant::now(),
            tools: 0,
            aborting: false,
            mode,
            saw_harness_plan: false,
            saw_error: false,
        }
    }
}

#[derive(Default)]
pub struct Account {
    pub username: String,
    /// 显示用的人名（Q-315）；老宿主不带时是空串，显示走 `shown_name` 回退到 `username`。
    pub display_name: String,
    pub company: String,
    /// 换没换企业看它（`auth_changed`）；名字可能为空，企业账号 uuid 总有，个人账号是空串。
    #[cfg(not(feature = "me"))]
    pub company_uuid: String,
    /// 下面两项只有团队版有：StablEdge Me 连上就是本机身份，没有改密。
    #[cfg(not(feature = "me"))]
    pub logged_in: bool,
    #[cfg(not(feature = "me"))]
    pub must_change_password: bool,
    /// 个人账号（`principal_kind = personal`，Q-305）：没有企业，`/whoami`、状态栏写「个人」。
    pub personal: bool,
    /// 企业开了内容合规检测（Q-314 §8）；个人身份、没开、老宿主为 `None`。StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub content_audit: Option<crate::team_gate::AuditNotice>,
}

pub struct App {
    term: Option<Term>,
    pub theme: Theme,
    rx: Receiver<Msg>,
    tx: Sender<Msg>,
    fallback: Fallback,
    pub bridge: Option<Bridge>,
    pub host_version: String,
    /// `hello.headless`：连上的宿主有没有窗口（老宿主不报时为 `None`）。
    pub host_headless: Option<bool>,
    pub screen: Screen,
    pub overlay: Option<Overlay>,
    pub account: Account,
    /// 宿主把凭据存在哪（`auth.credential_store`），登录页提示和进对话时的说明用。
    pub credential_store: crate::credential_store::CredentialStore,
    pub thread: Option<ThreadRef>,
    /// uuid → 项目名。
    pub workspaces: Vec<(String, String)>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub modes: ModeState,
    /// Complex 方案：运行中的停靠条、中断后的「继续 / 放弃」卡。
    pub harness: crate::harness::HarnessState,
    /// 手机随行（`hello.mobile`、`mobile_status`）。
    pub mobile: crate::mobile::MobileState,
    pub transcript: Transcript,
    pub editor: Editor,
    pub turn: Option<Turn>,
    /// 一轮在跑时按下发送的消息，轮次结束后依次发。
    pub queued: VecDeque<String>,
    pub prompts: VecDeque<Prompt>,
    /// 审批 / 提问卡被 Esc 收起（状态栏仍显示等你处理）。
    pub card_folded: bool,
    /// 审批卡展开看完整内容（Ctrl+O）。
    pub card_expanded: bool,
    pub plan: PlanUi,
    /// 「/」浮层的能力目录，第一次打开时拉。
    pub capabilities: Option<Vec<crate::slash::Capability>>,
    /// 上次 `/threads` 列出的对话，`/use 序号` 用。
    pub listed: Vec<ThreadRef>,
    /// 启动参数 `--thread`：第一次进对话屏时打开（用掉就清空）。
    pub startup_thread: Option<String>,
    /// `stabledge-tui login`：一进对话屏（登录成功或本来就已登录）就退出。
    pub login_only: bool,
    pub disconnected: bool,
    /// 断线后后台正在重连（输入框提示「正在重连」，不是「退出后重开」）。
    pub reconnecting: bool,
    /// 宿主转来的更新提示（没有新版为 `None`）。
    pub update: Option<crate::update::UpdateNotice>,
    /// 宿主的能力清单、更新查询状态（没查到、通道不可用）。
    pub host: crate::protocol::host_info::HostInfo,
    /// 登录页「保持登录」的档位和默认档（`hello.login`）。StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub login_days: crate::team_gate::SessionDays,
    /// 专注：宿主能力、当前状态、在等的小窗。
    pub focus: crate::focus::FocusState,
    /// 跟随外部改动（`threads_changed`）。
    pub sync: crate::sync::SyncState,
    /// 右侧对话栏：开关、在跑 / 未读、去抖重拉。
    pub sidebar: SidebarState,
    /// 通知中心的未读、待处理数（状态栏，`/notices`）。StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub notice_counts: crate::notices::NoticeCounts,
    backlog: VecDeque<Msg>,
    last_ctrl_c: Option<Instant>,
    last_esc: Option<Instant>,
    /// 提示行临时换成这句话，到点消失。
    pub flash: Option<(String, Instant)>,
    /// 小图标进入当前状态的时刻（动效从这里算）。
    logo_since: (SmallState, Instant),
    dirty: bool,
    /// 画布的大小（取窗口大小失败时沿用）；下一帧前要不要把画布改成这个大小。
    size: Size,
    repaint: bool,
    /// 什么时候整屏重画（见 `redraw`）。
    redraw: redraw::Redraw,
    last_draw: Instant,
    /// 消息区上一次画的高度（翻页用）。
    pub page: u16,
    /// 开着鼠标上报（滚轮滚对话区）；开了就要提示「按住 Shift 拖动选文字」。
    pub mouse: bool,
    /// 这次启动已经提示过了。
    mouse_hinted: bool,
    pub quit: bool,
}

impl App {
    /// `term` 为 `None` 时只改状态、不上屏（单测用 `TestBackend` 自己画）。
    pub fn new(
        mut term: Option<Term>,
        theme: Theme,
        (tx, rx): (Sender<Msg>, Receiver<Msg>),
        fallback: Fallback,
    ) -> Self {
        let now = Instant::now();
        let size = term.as_mut().map_or(crate::term::FALLBACK_SIZE, |t| {
            t.get_frame().area().as_size()
        });
        // 两帧之间的最小间隔由渲染档定（`RenderProfile::frame_gap`）。
        let last_draw = now - theme.profile.frame_gap();
        Self {
            term,
            theme,
            rx,
            tx,
            fallback,
            bridge: None,
            host_version: String::new(),
            host_headless: None,
            screen: Screen::Splash(Splash {
                phase: Phase::Connecting,
                started: now,
                failed: None,
            }),
            overlay: None,
            account: Account::default(),
            credential_store: Default::default(),
            thread: None,
            workspaces: Vec::new(),
            model: None,
            effort: None,
            modes: ModeState::default(),
            harness: crate::harness::HarnessState::default(),
            mobile: crate::mobile::MobileState::default(),
            transcript: Transcript::default(),
            editor: Editor::default(),
            turn: None,
            queued: VecDeque::new(),
            prompts: VecDeque::new(),
            card_folded: false,
            card_expanded: false,
            plan: PlanUi::default(),
            capabilities: None,
            listed: Vec::new(),
            startup_thread: None,
            login_only: false,
            disconnected: false,
            reconnecting: false,
            update: None,
            host: Default::default(),
            #[cfg(not(feature = "me"))]
            login_days: crate::team_gate::SessionDays::default(),
            focus: crate::focus::FocusState::default(),
            sync: crate::sync::SyncState::default(),
            sidebar: SidebarState::default(),
            #[cfg(not(feature = "me"))]
            notice_counts: Default::default(),
            backlog: VecDeque::new(),
            last_ctrl_c: None,
            last_esc: None,
            flash: None,
            logo_since: (SmallState::Idle, now),
            dirty: true,
            size,
            repaint: false,
            redraw: redraw::Redraw::default(),
            last_draw,
            page: 10,
            mouse: false,
            mouse_hinted: false,
            quit: false,
        }
    }

    pub fn start_connect(&mut self) {
        crate::startup::spawn_attempt(self.fallback, self.tx.clone());
    }

    pub fn tx(&self) -> Sender<Msg> {
        self.tx.clone()
    }

    pub fn run(&mut self) {
        self.start_connect();
        while !self.quit {
            let msg = match self.backlog.pop_front() {
                Some(msg) => msg,
                None => match self.wait_time() {
                    Some(wait) => match self.rx.recv_timeout(wait) {
                        Ok(msg) => msg,
                        Err(RecvTimeoutError::Timeout) => {
                            self.run_due_sidebar_reload();
                            #[cfg(not(feature = "me"))]
                            self.run_due_keyring_restore();
                            self.dirty = true;
                            self.draw_if_due();
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => Msg::Disconnected,
                    },
                    None => self.rx.recv().unwrap_or(Msg::Disconnected),
                },
            };
            self.handle(msg);
            self.run_due_sidebar_reload();
            self.draw_if_due();
        }
    }

    fn handle(&mut self, msg: Msg) {
        self.dirty = true;
        match msg {
            Msg::Input(event) => self.on_input(event),
            Msg::Reply { id, result } => self.on_reply(id, result),
            Msg::Event { name, data } => self.on_event(&name, data),
            Msg::Startup(update) => self.on_startup(update),
            Msg::Disconnected => self.on_disconnected(),
            Msg::BridgeClosed => self.on_bridge_closed(),
            Msg::Reconnect(outcome) => self.on_reconnect(outcome),
        }
    }

    pub fn notice(&mut self, text: impl Into<String>) {
        self.transcript.push(Block::Notice(text.into()));
    }

    pub fn warn(&mut self, text: impl Into<String>) {
        self.transcript.push(Block::Warn(text.into()));
    }

    pub fn fail(&mut self, error: &RemoteError) {
        self.transcript.push(Block::Error {
            title: t!("tui:chat.failed"),
            message: error.to_string(),
        });
    }

    pub fn flash(&mut self, text: impl Into<String>) {
        self.flash = Some((text.into(), Instant::now() + FLASH_FOR));
    }

    /// 退出前：回主屏。
    pub fn shutdown(&mut self) {
        self.term = None;
        crate::term::restore();
    }
}
