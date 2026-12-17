/**
 * 界面骨架图标位（方案 2.10 第 2 点）。同一个 lucide 图标在不同位置想换成不同样子时按位置换：
 * 组件写 `<SlotIcon slot={ICON_SLOT.NAV_SETTINGS} />`，主题 manifest 用 `icons.bySlot["nav.settings"]`。
 * 图标位优先于图标名；两边都没给时渲染这里登记的默认 lucide 图标。
 *
 * 门禁 icon-slot-bypass（scripts/check-theme-icons.mjs）双向对账：这里登记了但没有挂载点、
 * 或挂载点引用了这里没有的图标位都报错；挂载了图标位的文件不能再直接导入该位的默认图标。
 * 宿主校验用的 protocol/theme/icon-names.json 由 `npm run codegen:theme-icons` 从本文件生成。
 */
import type { IconSizeTier } from "./constants";
import type { ThemeableIconName } from "./registered";

export const ICON_SLOT = {
  NAV_CHAT: "nav.chat",
  NAV_KB: "nav.kb",
  NAV_SKILLS: "nav.skills",
  NAV_AUTOMATION: "nav.automation",
  NAV_ISSUES: "nav.issues",
  NAV_TEAM: "nav.team",
  NAV_REMOTE_CONTROL: "nav.remoteControl",
  NAV_SETTINGS: "nav.settings",
  NAV_LOGOUT: "nav.logout",
  NAV_ACCOUNT_MENU: "nav.accountMenu",
  TITLEBAR_MINIMIZE: "titlebar.minimize",
  TITLEBAR_MAXIMIZE: "titlebar.maximize",
  TITLEBAR_RESTORE: "titlebar.restore",
  TITLEBAR_CLOSE: "titlebar.close",
  TITLEBAR_SEARCH: "titlebar.search",
  TITLEBAR_SIDEBAR_COLLAPSE: "titlebar.sidebarCollapse",
  TITLEBAR_SIDEBAR_EXPAND: "titlebar.sidebarExpand",
  COMPOSER_SEND: "composer.send",
  COMPOSER_STOP: "composer.stop",
  COMPOSER_SEND_FOCUS: "composer.sendFocus",
  COMPOSER_THINKING: "composer.thinking",
  COMPOSER_HISTORY: "composer.history",
  COMPOSER_ATTACH: "composer.attach",
  COMPOSER_VOICE: "composer.voice",
  COMPOSER_SELECTOR_CHEVRON: "composer.selectorChevron",
  COMPOSER_OPTION_CHECKED: "composer.optionChecked",
  CHAT_SCROLL_TO_BOTTOM: "chat.scrollToBottom",
  STATUS_RUNNING: "status.running",
  STATUS_SUCCESS: "status.success",
  STATUS_ERROR: "status.error",
  STATUS_INTERRUPTED: "status.interrupted",
  TOOL_EXPAND: "tool.expand",
  TOOL_COLLAPSE: "tool.collapse",
  MESSAGE_COPY: "message.copy",
  MESSAGE_COPIED: "message.copied",
  MESSAGE_QUOTE: "message.quote",
  MESSAGE_FORK: "message.fork",
  SIDEBAR_NEW_THREAD: "sidebar.newThread",
  SIDEBAR_NEW_PROJECT: "sidebar.newProject",
  SIDEBAR_PINNED: "sidebar.pinned",
  SIDEBAR_THREAD_MORE: "sidebar.threadMore",
  SIDEBAR_SHOW_MORE: "sidebar.showMore",
  SIDEBAR_SHOW_LESS: "sidebar.showLess",
  SIDEBAR_FOLDER_CHEVRON: "sidebar.folderChevron",
  SIDEBAR_THREAD_SUBAGENT: "sidebar.threadSubagent",
  SIDEBAR_THREAD_FORK: "sidebar.threadFork",
  SIDEBAR_THREAD_BACKUP: "sidebar.threadBackup",
  MODAL_CLOSE: "modal.close",
  MENU_MORE: "menu.more",
  PAGE_SEARCH: "page.search",
  PAGE_SEARCH_CLEAR: "page.searchClear",
  TAB_CLOSE: "tab.close",
  TAB_PINNED: "tab.pinned",
  PANE_HIDE: "pane.hide",
  FILE_TREE_EXPANDED: "fileTree.expanded",
  FILE_TREE_COLLAPSED: "fileTree.collapsed",
  FILES_SEARCH: "files.search",
  FILES_OPEN_FOLDER: "files.openFolder",
  FILES_VERSIONS: "files.versions",
  FILES_REFRESH: "files.refresh",
  SCREENSHOT_TOOL_RECT: "screenshot.toolRect",
  SCREENSHOT_TOOL_ARROW: "screenshot.toolArrow",
  SCREENSHOT_TOOL_TEXT: "screenshot.toolText",
  SCREENSHOT_TOOL_MOSAIC: "screenshot.toolMosaic",
  SCREENSHOT_TOOL_MOSAIC_BOX: "screenshot.toolMosaicBox",
  SCREENSHOT_UNDO: "screenshot.undo",
  SCREENSHOT_CANCEL: "screenshot.cancel",
  SCREENSHOT_DONE: "screenshot.done",
} as const;

export type IconSlot = (typeof ICON_SLOT)[keyof typeof ICON_SLOT];

export type IconSlotSpec = {
  /** 主题没换这个位时渲染的 lucide 图标（也是 byName 回退用的名字）。 */
  icon: ThemeableIconName;
  /** 尺寸档，给主题作者出图参考；挂载点显式传了 size 时以挂载点为准。 */
  size: IconSizeTier;
  /** 是否允许彩色图（<img>）；不允许时彩色源按遮罩画，颜色仍跟随文字色。 */
  colored: boolean;
};

const S = ICON_SLOT;

export const ICON_SLOT_DEFAULTS: Readonly<Record<IconSlot, IconSlotSpec>> = {
  [S.NAV_CHAT]: { icon: "MessageSquare", size: "lg", colored: true },
  [S.NAV_KB]: { icon: "FolderTree", size: "lg", colored: true },
  [S.NAV_SKILLS]: { icon: "Puzzle", size: "lg", colored: true },
  [S.NAV_AUTOMATION]: { icon: "Workflow", size: "lg", colored: true },
  [S.NAV_ISSUES]: { icon: "Inbox", size: "lg", colored: true },
  [S.NAV_TEAM]: { icon: "Network", size: "lg", colored: true },
  [S.NAV_REMOTE_CONTROL]: { icon: "RadioTower", size: "lg", colored: true },
  [S.NAV_SETTINGS]: { icon: "Settings", size: "lg", colored: true },
  [S.NAV_LOGOUT]: { icon: "LogOut", size: "lg", colored: false },
  [S.NAV_ACCOUNT_MENU]: { icon: "ChevronUp", size: "sm", colored: false },
  [S.TITLEBAR_MINIMIZE]: { icon: "Minus", size: "sm", colored: false },
  [S.TITLEBAR_MAXIMIZE]: { icon: "Square", size: "xs", colored: false },
  [S.TITLEBAR_RESTORE]: { icon: "Copy", size: "xs", colored: false },
  [S.TITLEBAR_CLOSE]: { icon: "X", size: "sm", colored: false },
  [S.TITLEBAR_SEARCH]: { icon: "Search", size: "sm", colored: false },
  [S.TITLEBAR_SIDEBAR_COLLAPSE]: { icon: "PanelLeftClose", size: "md", colored: false },
  [S.TITLEBAR_SIDEBAR_EXPAND]: { icon: "PanelLeftOpen", size: "md", colored: false },
  [S.COMPOSER_SEND]: { icon: "ArrowUp", size: "md", colored: true },
  [S.COMPOSER_STOP]: { icon: "Square", size: "sm", colored: true },
  [S.COMPOSER_SEND_FOCUS]: { icon: "Focus", size: "md", colored: true },
  [S.COMPOSER_THINKING]: { icon: "Brain", size: "xs", colored: true },
  [S.COMPOSER_HISTORY]: { icon: "History", size: "xs", colored: false },
  [S.COMPOSER_ATTACH]: { icon: "Paperclip", size: "md", colored: true },
  [S.COMPOSER_VOICE]: { icon: "Mic", size: "md", colored: true },
  [S.COMPOSER_SELECTOR_CHEVRON]: { icon: "ChevronDown", size: "xs", colored: false },
  [S.COMPOSER_OPTION_CHECKED]: { icon: "Check", size: "xs", colored: false },
  [S.CHAT_SCROLL_TO_BOTTOM]: { icon: "ChevronDown", size: "md", colored: false },
  [S.STATUS_RUNNING]: { icon: "Loader2", size: "sm", colored: false },
  [S.STATUS_SUCCESS]: { icon: "Check", size: "sm", colored: false },
  [S.STATUS_ERROR]: { icon: "X", size: "sm", colored: false },
  [S.STATUS_INTERRUPTED]: { icon: "CircleSlash", size: "sm", colored: false },
  [S.TOOL_EXPAND]: { icon: "ChevronRight", size: "sm", colored: false },
  [S.TOOL_COLLAPSE]: { icon: "ChevronDown", size: "sm", colored: false },
  [S.MESSAGE_COPY]: { icon: "Copy", size: "sm", colored: false },
  [S.MESSAGE_COPIED]: { icon: "Check", size: "sm", colored: false },
  [S.MESSAGE_QUOTE]: { icon: "Quote", size: "sm", colored: false },
  [S.MESSAGE_FORK]: { icon: "Split", size: "sm", colored: false },
  [S.SIDEBAR_NEW_THREAD]: { icon: "Plus", size: "sm", colored: true },
  [S.SIDEBAR_NEW_PROJECT]: { icon: "FolderPlus", size: "lg", colored: true },
  [S.SIDEBAR_PINNED]: { icon: "Pin", size: "xs", colored: true },
  [S.SIDEBAR_THREAD_MORE]: { icon: "MoreHorizontal", size: "sm", colored: false },
  [S.SIDEBAR_SHOW_MORE]: { icon: "ChevronDown", size: "sm", colored: false },
  [S.SIDEBAR_SHOW_LESS]: { icon: "ChevronUp", size: "sm", colored: false },
  [S.SIDEBAR_FOLDER_CHEVRON]: { icon: "ChevronRight", size: "xs", colored: false },
  [S.SIDEBAR_THREAD_SUBAGENT]: { icon: "Bot", size: "sm", colored: true },
  [S.SIDEBAR_THREAD_FORK]: { icon: "Split", size: "sm", colored: true },
  [S.SIDEBAR_THREAD_BACKUP]: { icon: "GitBranch", size: "sm", colored: true },
  [S.MODAL_CLOSE]: { icon: "X", size: "md", colored: false },
  [S.MENU_MORE]: { icon: "MoreHorizontal", size: "md", colored: false },
  [S.PAGE_SEARCH]: { icon: "Search", size: "md", colored: false },
  [S.PAGE_SEARCH_CLEAR]: { icon: "X", size: "md", colored: false },
  [S.TAB_CLOSE]: { icon: "X", size: "xs", colored: false },
  [S.TAB_PINNED]: { icon: "Pin", size: "xs", colored: true },
  [S.PANE_HIDE]: { icon: "X", size: "sm", colored: false },
  [S.FILE_TREE_EXPANDED]: { icon: "ChevronDown", size: "sm", colored: false },
  [S.FILE_TREE_COLLAPSED]: { icon: "ChevronRight", size: "sm", colored: false },
  [S.FILES_SEARCH]: { icon: "Search", size: "sm", colored: false },
  [S.FILES_OPEN_FOLDER]: { icon: "FolderOpen", size: "sm", colored: true },
  [S.FILES_VERSIONS]: { icon: "History", size: "sm", colored: false },
  [S.FILES_REFRESH]: { icon: "RefreshCw", size: "sm", colored: false },
  [S.SCREENSHOT_TOOL_RECT]: { icon: "Square", size: "lg", colored: false },
  [S.SCREENSHOT_TOOL_ARROW]: { icon: "ArrowUpRight", size: "lg", colored: false },
  [S.SCREENSHOT_TOOL_TEXT]: { icon: "Type", size: "lg", colored: false },
  [S.SCREENSHOT_TOOL_MOSAIC]: { icon: "MosaicBrush", size: "lg", colored: false },
  [S.SCREENSHOT_TOOL_MOSAIC_BOX]: { icon: "MosaicBox", size: "lg", colored: false },
  [S.SCREENSHOT_UNDO]: { icon: "Undo2", size: "lg", colored: false },
  [S.SCREENSHOT_CANCEL]: { icon: "X", size: "lg", colored: false },
  [S.SCREENSHOT_DONE]: { icon: "Check", size: "lg", colored: false },
};

/** 主题 manifest `icons.bySlot` 允许的全部键（按登记顺序），P4 与宿主校验用。 */
export const THEMEABLE_ICON_SLOTS: readonly IconSlot[] = Object.freeze(Object.values(ICON_SLOT));
