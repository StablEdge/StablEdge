//! 专注用到的文案键（`src/i18n/locales/<lang>/tui.json` 的 `focus` 组，或复用图形版 `chat:focus.*`）。
//!
//! 桥返回给终端的错误一律经 `tui_bridge::text::localized(code, key, params)`：客户端按自己的语言
//! 渲染 `message_key`，`message` 是宿主按当前界面语言渲染好的。自动轮次的正文是发给 agent、也会写进
//! 对话记录的文字，用 `text::render` 按宿主界面语言渲染。

// ---- 新键（tui:focus.*）----
pub(super) const THREAD_ACTIVE: &str = "tui:focus.error.threadActive";
pub(super) const GUI_ACTIVE: &str = "tui:focus.error.guiActive";
pub(super) const NOT_ACTIVE: &str = "tui:focus.error.notActive";
pub(super) const TOO_MANY_TERMINALS: &str = "tui:focus.error.tooManyTerminals";
pub(super) const TOO_MANY_TARGETS: &str = "tui:focus.error.tooManyTargets";
pub(super) const REQUIREMENT_TOO_LONG: &str = "tui:focus.error.requirementTooLong";
pub(super) const TOO_MANY_MASKS: &str = "tui:focus.error.tooManyMasks";
pub(super) const NO_TARGETS: &str = "tui:focus.error.noTargets";
pub(super) const BAD_TARGET: &str = "tui:focus.error.badTarget";
pub(super) const BAD_REGIONS: &str = "tui:focus.error.badRegions";
pub(super) const BAD_WATCH_IDS: &str = "tui:focus.error.badWatchIds";
pub(super) const BAD_INITIAL: &str = "tui:focus.error.badInitial";
pub(super) const OWN_WINDOW: &str = "tui:focus.error.ownWindow";
pub(super) const WINDOW_GONE: &str = "tui:focus.error.windowGone";
pub(super) const DISPLAY_GONE: &str = "tui:focus.error.displayGone";
pub(super) const TERMINAL_GONE: &str = "tui:focus.error.terminalGone";
pub(super) const WATCH_NOT_FOUND: &str = "tui:focus.error.watchNotFound";
pub(super) const TERMINAL_NO_REGIONS: &str = "tui:focus.error.terminalNoRegions";
#[cfg(feature = "focus-screen")]
pub(super) const LIST_FAILED: &str = "tui:focus.error.listFailed";
/// 「不认识的专注方法 {{method}}」（客户端比宿主新时会碰到）。
pub(super) const UNKNOWN_METHOD: &str = "tui:focus.error.unknownMethod";
/// 自动轮次正文里多个目标名之间的分隔符（中文「、」，英文「, 」）。
pub(super) const TARGET_SEPARATOR: &str = "tui:focus.auto.targetSeparator";
/// `tui-i18n` 分支 `bridge` 组的「还没登录」（约定文档里的示例键），这里直接复用。
pub(super) const NOT_LOGGED_IN: &str = "tui:bridge.notLoggedIn";

// ---- 复用图形版（chat:focus.*）----
/// 「画面有变化：{{targets}}」
pub(super) const AUTO_CHANGED: &str = "chat:focus.auto.changed";
/// 「终端报错：{{name}} · {{reason}}」
pub(super) const AUTO_TERMINAL: &str = "chat:focus.auto.terminal";
pub(super) const HIT_KEYWORD: &str = "chat:focus.terminal.hitKeyword";
pub(super) const HIT_EXIT_CODE: &str = "chat:focus.terminal.hitExitCode";
pub(super) const HIT_EXIT_CODE_COLLAPSED: &str = "chat:focus.terminal.hitExitCodeCollapsed";
/// 「{{name}} · SSH」
pub(super) const SSH_LABEL: &str = "chat:focus.terminal.sshLabel";
/// 「显示器 {{index}}」
pub(super) const DISPLAY_NAME: &str = "chat:focus.picker.displayName";
