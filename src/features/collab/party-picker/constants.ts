/**
 * PartyPicker（统一选人框）的常量：选择模式、搜索状态、按键、节流与样式。
 * 文案沿用 `colleagueShare` 命名空间的选人 key（`send.recipients.*`）；MC3 只新增「未分组」一条。
 * 命名空间的唯一定义在这里，同事分享的 `COLLEAGUE_SHARE_I18N_NS` 转引这一份（Me 剥掉了同事分享，
 * 输入框的 `@` 选人菜单仍用这些文案）。
 */
export const PARTY_I18N_NS = "colleagueShare";

/** 单选（派给同事、发消息）或多选（转发收件人）。 */
export const PARTY_PICK_MODE = {
  SINGLE: "single",
  MULTIPLE: "multiple",
} as const;
export type PartyPickMode = (typeof PARTY_PICK_MODE)[keyof typeof PARTY_PICK_MODE];

/** 选中行怎么标：选人框打勾；IM 通讯录整行高亮表示「正在看这个会话」。 */
export const PARTY_SELECTION_MARK = {
  CHECK: "check",
  HIGHLIGHT: "highlight",
} as const;
export type PartySelectionMark = (typeof PARTY_SELECTION_MARK)[keyof typeof PARTY_SELECTION_MARK];

/** 远端搜索的状态；本地候选恒为 ready。 */
export const PARTY_SEARCH_STATE = {
  LOADING: "loading",
  READY: "ready",
  /** 个人账号没有企业同事可选。 */
  UNAVAILABLE: "unavailable",
  FAILED: "failed",
} as const;
export type PartySearchState = (typeof PARTY_SEARCH_STATE)[keyof typeof PARTY_SEARCH_STATE];

/** 搜索输入的节流（与原发送面板选人一致）。 */
export const PARTY_SEARCH_DEBOUNCE_MS = 200;

/** 键盘操作用到的按键。 */
export const PARTY_KEYS = {
  next: "ArrowDown",
  prev: "ArrowUp",
  first: "Home",
  last: "End",
  pick: "Enter",
  close: "Escape",
} as const;

/**
 * 选项行上的序号属性。名字与输入框技能菜单的 `SKILL_MENU_IDX_ATTR` 一致：
 * 输入框 @ 菜单的键盘滚动按这个属性找行。
 */
export const PARTY_OPTION_IDX_ATTR = "data-menu-idx";

/** 默认 testid（输入框 @ 菜单沿用自己的 `mention-*`）。 */
export const PARTY_TEST_ID = {
  NOTICE: "party-notice",
  TRUNCATED: "party-truncated",
  SELECTED: "party-selected",
  RETRY: "party-retry",
  GROUP: "party-group",
} as const;

/** groupByOrg：department_name 为空的人归入的组 key（排在最后）。 */
export const PARTY_UNGROUPED_KEY = "__ungrouped__";

/** 统一的文案 key（与原发送面板选人同一套）。 */
export const PARTY_TEXT_KEY = {
  search: "send.recipients.search",
  remove: "send.recipients.remove",
  loading: "send.recipients.loading",
  unavailable: "send.recipients.unavailable",
  failed: "send.recipients.loadFailed",
  empty: "send.recipients.empty",
  truncated: "send.recipients.truncated",
  limit: "send.recipients.limit",
  retry: "send.status.retry",
  ungrouped: "send.recipients.ungrouped",
} as const;

/**
 * 「群聊 / 私聊」两套文案：详细版（发送面板，带说明）与紧凑版（IM 窗继续转发）。
 * 两套 key 早已存在，这里只集中引用。
 */
export const PARTY_SCOPE_TEXT_KEY = {
  detailed: {
    label: "send.replyMode.label",
    group: "send.replyMode.group",
    private: "send.replyMode.private",
    hintPrefix: "send.replyMode.",
    hintSuffix: "Hint",
  },
  compact: {
    label: "viewer.mode.label",
    group: "viewer.mode.group",
    private: "viewer.mode.private",
  },
} as const;

export const PARTY_AVATAR_ICON_SIZE = 12;
export const PARTY_CHECK_ICON_SIZE = 14;

/** 样式（语义 token，明暗随主题变量切换）。 */
export const PARTY_STYLE = {
  section: "flex flex-col gap-1",
  title: "mb-0.5 text-caption font-medium text-fg-secondary",
  list: "max-h-48 overflow-y-auto",
  listEmbedded: "max-h-40 overflow-y-auto",
  /** fill：撑满父级剩余高度（父级须是 flex 列），只在内容超出时滚动。 */
  sectionFill: "flex min-h-48 flex-1 flex-col gap-1",
  listFill: "min-h-24 flex-1 overflow-y-auto",
  option:
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body transition-colors disabled:cursor-not-allowed disabled:opacity-50",
  optionIdle: "text-fg hover:bg-surface-hover",
  optionActive: "bg-surface-hover text-fg",
  /** 整行高亮：与消息浮窗选中行同一个中性灰（暗色下 surface-active 与浮层同色，看不出来）。 */
  optionSelected: "bg-chat-message-row-selected text-fg",
  avatar: "h-6 w-6 shrink-0 rounded-full object-cover",
  avatarFallback:
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-chat-block text-fg-muted",
  name: "block truncate font-medium",
  subtitle: "block truncate text-micro text-fg-subtle",
  check: "shrink-0 text-brand-500",
  notice: "px-2 py-1.5 text-caption text-fg-subtle select-none",
  retry: "ml-1 text-caption text-info hover:underline",
  chips: "flex flex-wrap gap-1.5",
  chip: "inline-flex max-w-[10rem] items-center gap-1 rounded-full bg-surface-active px-2 py-0.5 text-caption text-fg",
  chipRemove: "shrink-0 text-fg-subtle hover:text-fg",
  hint: "text-caption text-fg-subtle",
  groupTitle: "px-2 pb-0.5 pt-1.5 text-micro font-medium text-fg-subtle select-none",
} as const;
