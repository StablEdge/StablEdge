/**
 * 分区错误边界（RegionErrorBoundary）用到的常量：日志里的分区名、文案键、测试 id。
 * 分区名只进日志，不显示给用户；改名会影响按日志排查的关键字，别随手改。
 */

export const ERROR_REGION = {
  CHAT_WORKSPACE: "chat-workspace",
  PRIMARY_PAGE: "primary-page",
  TITLEBAR_LEFT: "titlebar-left",
  TITLEBAR_CENTER: "titlebar-center",
  TITLEBAR_RIGHT: "titlebar-right",
  SIDEBAR: "main-nav-sidebar",
  SIDEBAR_FLOATING: "chat-sidebar-floating",
  GIT_STATUS_BAR: "git-status-bar",
  CONVERSATION_SEARCH: "conversation-search",
  SYSTEM_REMINDER: "system-reminder",
  MESSAGE_CENTER: "message-center-effects",
  COLLEAGUE_IM_BRIDGE: "colleague-im-bridge",
  USAGE_INTRO: "usage-intro",
  DIALOG_HOSTS: "main-window-dialogs",
  CLOSE_DIALOGS: "window-close-dialogs",
  AUTH_ENTRY: "auth-entry",
  ONBOARDING: "onboarding",
  UPDATE_MODAL: "update-modal",
  MOBILE_COMPANION: "mobile-companion",
  SKIN_BRIDGE: "skin-bridge",
  ME_CORE: "me-core",
  MESSAGE_LIST: "chat-message-list",
  MESSAGE_ITEM: "chat-message-item",
  TOOL_CARD: "chat-tool-card",
  WINDOW_COLLEAGUE_IM: "window-colleague-im",
  COLLEAGUE_IM_PANEL: "colleague-im-panel",
  WINDOW_FOCUS_PICK: "window-focus-pick",
  WINDOW_SCREENSHOT_OVERLAY: "window-screenshot-overlay",
  WINDOW_PLUGIN: "window-plugin",
} as const;

export type ErrorRegion = (typeof ERROR_REGION)[keyof typeof ERROR_REGION];

/** shell 命名空间下的文案键。 */
export const REGION_ERROR_I18N_NS = "shell";
export const REGION_ERROR_I18N_KEY = {
  title: "regionError.title",
  desc: "regionError.desc",
  retry: "regionError.retry",
  backToChat: "regionError.backToChat",
  reload: "regionError.reload",
  close: "regionError.close",
} as const;

export const REGION_ERROR_TEST_ID = {
  panel: "region-error-panel",
  retry: "region-error-retry",
  backToChat: "region-error-back-to-chat",
  reload: "region-error-reload",
  close: "region-error-close",
} as const;

/** 日志前缀，后面接分区名。 */
export const REGION_ERROR_LOG_PREFIX = "[region-error]";
