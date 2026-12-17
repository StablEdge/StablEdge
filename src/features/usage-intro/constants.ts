/**
 * 首次登录功能介绍 — 偏好键、步骤定义与 testid（单一来源）。
 * UI 文案见 `usage-intro` i18n namespace。
 */

/** 导览已完成（值 `"1"` = 不再自动弹出）。 */
export const PREF_KEY_USAGE_INTRO_COMPLETED = "usage.intro.completed";
/** 完成时间 ISO 字符串（审计 / 未来按时间过滤的形状预留）。 */
export const PREF_KEY_USAGE_INTRO_COMPLETED_AT = "usage.intro.completedAt";
/**
 * 欢迎卡点过「稍后再说」（值 `"1"`）。只再自动弹一次：下次启动再弹时当场记成已完成，
 * 之后只能从「帮助 › 使用引导」打开。
 */
export const PREF_KEY_USAGE_INTRO_POSTPONED = "usage.intro.postponed";
/** 欢迎卡点「跳过导览」的时间（ISO）：有它就连各页的页面导览也不自动弹，开场动画照常。 */
export const PREF_KEY_USAGE_INTRO_SKIPPED_ALL_AT = "usage.intro.skippedAllAt";
/** 进页面后等这么久再弹页面导览，让页头和正文先挂好（毫秒）。 */
export const PAGE_TOUR_START_DELAY_MS = 600;

/** 老用户升级后不弹整套导览，只给这条轻提示；停留时长（毫秒），可提前关掉。 */
export const USAGE_INTRO_RETURNING_HINT_MS = 12_000;
export const USAGE_INTRO_RETURNING_HINT_TESTID = "usage-intro-returning-hint";

/** Vite 注入：E2E / CI 跳过自动激活导览。 */
export const VITE_ENV_SKIP_USAGE_INTRO = "VITE_STABLEDGE_SKIP_USAGE_INTRO";

/** Spotlight 锚点：`data-usage-intro-target` 取值。 */
export const USAGE_INTRO_TARGET_NAV = "nav";
export const USAGE_INTRO_TARGET_FILE = "file";
export const USAGE_INTRO_TARGET_CHAT = "chat";
export const USAGE_INTRO_TARGET_COMPOSER = "composer";
export const USAGE_INTRO_TARGET_EDITOR = "editor";
/** 系统窗口顶栏中间的对话搜索框（`TitlebarConversationSearch`）。 */
export const USAGE_INTRO_TARGET_SEARCH = "search";
/** 系统窗口顶栏右侧按钮组（消息、布局下拉等）。 */
export const USAGE_INTRO_TARGET_TITLEBAR_ACTIONS = "titlebar-actions";
/** 顶栏「布局」下拉按钮：显隐各栏的真实入口（`WorkspaceLayoutPresetControls`）。 */
export const USAGE_INTRO_TARGET_LAYOUT_MENU = "layout-menu";
/** Demo 对话区右上角的编辑器开关，对应真实的 `ChatViewToolbar`。 */
export const USAGE_INTRO_TARGET_EDITOR_TOGGLE = "editor-toggle";
/** 以下两步无 DOM 锚点，spotlight 退化为全屏遮罩 + 居中卡片。 */
export const USAGE_INTRO_TARGET_SHORTCUTS = "shortcuts";
export const USAGE_INTRO_TARGET_COMPLETE = "complete";

/** 一级导航单个菜单项的锚点（`MainNavSidebar` 按菜单 id 挂载）。 */
export function usageIntroNavTarget(tabId: string): string {
  return `nav-${tabId}`;
}

export const USAGE_INTRO_TESTID = {
  OVERLAY: "usage-intro-overlay",
  DEMO_WORKSPACE: "usage-intro-demo-workspace",
  WELCOME: "usage-intro-welcome",
  WELCOME_START: "usage-intro-welcome-start",
  WELCOME_LATER: "usage-intro-welcome-later",
  WELCOME_SKIP: "usage-intro-welcome-skip",
  SKIP: "usage-intro-skip",
  PREV: "usage-intro-prev",
  NEXT: "usage-intro-next",
  START: "usage-intro-start",
  DOT: "usage-intro-dot",
} as const;

export const USAGE_INTRO_DEMO_SKELETON_MS = 700;

/**
 * 步骤结构（title/body 由 i18n 解析）。
 *
 * 新安装默认只有对话区（0.4.6），所以 Demo 一开始也只有对话区；「项目文件」「编辑器」两步
 * 是引导打开：`entryTarget` 是打开这一栏的真实入口，和展开后的栏一起高亮；`reveals` 表示
 * 从这一步起 Demo 里把这一栏展开（往回翻会收起）。
 *
 * 知识库、能力中心、任务中心、远端控制不在首次导览里讲，第一次进这些页时由页面导览讲。
 */
export const USAGE_INTRO_STEP_DEFS = [
  {
    id: "chat",
    target: USAGE_INTRO_TARGET_CHAT,
    titleKey: "steps.chat.title",
    bodyKey: "steps.chat.body",
  },
  {
    id: "composer",
    target: USAGE_INTRO_TARGET_COMPOSER,
    titleKey: "steps.composer.title",
    bodyKey: "steps.composer.body",
  },
  {
    id: "file",
    target: USAGE_INTRO_TARGET_FILE,
    entryTarget: USAGE_INTRO_TARGET_LAYOUT_MENU,
    reveals: "file",
    titleKey: "steps.file.title",
    bodyKey: "steps.file.body",
  },
  {
    id: "editor",
    target: USAGE_INTRO_TARGET_EDITOR,
    entryTarget: USAGE_INTRO_TARGET_EDITOR_TOGGLE,
    reveals: "editor",
    titleKey: "steps.editor.title",
    bodyKey: "steps.editor.body",
  },
  {
    id: "search",
    target: USAGE_INTRO_TARGET_SEARCH,
    titleKey: "steps.search.title",
    bodyKey: "steps.search.body",
  },
  {
    id: "titlebar-actions",
    target: USAGE_INTRO_TARGET_TITLEBAR_ACTIONS,
    titleKey: "steps.titlebarActions.title",
    bodyKey: "steps.titlebarActions.body",
  },
  {
    id: "nav",
    target: USAGE_INTRO_TARGET_NAV,
    titleKey: "steps.nav.title",
    bodyKey: "steps.nav.body",
  },
  {
    id: "shortcuts",
    target: USAGE_INTRO_TARGET_SHORTCUTS,
    titleKey: "steps.shortcuts.title",
    bodyKey: "steps.shortcuts.body",
  },
  {
    id: "complete",
    target: USAGE_INTRO_TARGET_COMPLETE,
    titleKey: "steps.complete.title",
    bodyKey: "steps.complete.body",
  },
] as const;

export const USAGE_INTRO_STEP_COUNT = USAGE_INTRO_STEP_DEFS.length;

/** 已实现步骤的上界（含）。 */
export const USAGE_INTRO_LAST_STEP_INDEX = USAGE_INTRO_STEP_COUNT - 1;

/** 无 DOM 锚点的步骤（快捷键速览、终态卡片）。 */
export function isCenteredIntroStep(target: string): boolean {
  return target === USAGE_INTRO_TARGET_SHORTCUTS || target === USAGE_INTRO_TARGET_COMPLETE;
}

/** 快捷键速览：`mod` 渲染为 Ctrl / ⌘；文案 key 在 `usage-intro` namespace。 */
export const USAGE_INTRO_SHORTCUTS = [
  { keys: ["Enter"], labelKey: "shortcuts.send" },
  { keys: ["Shift", "Enter"], labelKey: "shortcuts.newline" },
  { keys: ["mod", "F"], labelKey: "shortcuts.findPane" },
  { keys: ["mod", "Shift", "F"], labelKey: "shortcuts.searchAll" },
  { keys: ["mod", "Shift", "N"], labelKey: "shortcuts.newFile" },
  { keys: ["mod", "click"], labelKey: "shortcuts.openFile" },
] as const;
