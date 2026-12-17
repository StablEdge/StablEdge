/**
 * 岛对话切换器的样式与文案 key（单一来源，组件里不散落类名 / 魔法值）。
 * 只用语义 token；尺寸与 `ConversationHistoryMenu` 同一档（w-72、24rem 封顶）。
 */
import type { IslandStatus } from "./islandStatus";

export const ISLAND_SWITCHER_CHEVRON_SIZE = 14;
export const ISLAND_SWITCHER_ICON_SIZE = 13;
/** 下拉离标题按钮的距离（逻辑像素，传给 Floating UI）。 */
export const ISLAND_SWITCHER_OFFSET = 4;

export const ISLAND_SWITCHER_PANEL_CLASS =
  "w-72 overflow-y-auto rounded-lg border border-line bg-surface-overlay py-1 shadow-lg";
export const ISLAND_SWITCHER_PANEL_MAX_HEIGHT = "min(24rem, var(--overlay-available-height))";

export const ISLAND_SWITCHER_GROUP_LABEL_CLASS =
  "px-3 pb-0.5 pt-2 text-micro font-medium uppercase tracking-wide text-fg-muted";
export const ISLAND_SWITCHER_DIVIDER_CLASS = "my-1 h-px bg-line";
export const ISLAND_SWITCHER_EMPTY_CLASS = "px-3 py-3 text-body text-fg-muted";

/** 「+ 新对话」与每行主按钮共用的行样式。 */
export const ISLAND_SWITCHER_ITEM_CLASS =
  "flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-body transition-colors";
export const ISLAND_SWITCHER_ROW_CLASS = "group flex w-full items-center pr-1";
export const ISLAND_SWITCHER_ROW_ACTIVE_CLASS = "bg-surface-active text-fg";
export const ISLAND_SWITCHER_ROW_IDLE_CLASS = "text-fg-history-inactive hover:bg-surface-hover";
/** 悬停才出现的 ⋯；菜单开着时保持可见。 */
export const ISLAND_SWITCHER_MORE_CLASS =
  "shrink-0 rounded-md p-1 text-fg-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100";
export const ISLAND_SWITCHER_RENAME_CLASS =
  "mx-2 my-1 min-w-0 flex-1 rounded-md bg-surface px-2 py-1 text-body text-fg outline-none ring-1 ring-brand-200";

/** 标题旁「别的岛对话有事」的小黄点。 */
export const ISLAND_SWITCHER_ALERT_CLASS = "h-1.5 w-1.5 shrink-0 rounded-full bg-warning";

/** 每行的状态：圆点颜色与小球状态环同一套语义（回复中品牌色、等你处理红、未读绿）。 */
export const ISLAND_ROW_STATUS_DOT_CLASS: Record<Exclude<IslandStatus, "idle">, string> = {
  streaming: "bg-brand-500 animate-pulse",
  attention: "bg-danger",
  unread: "bg-success",
};
export const ISLAND_ROW_STATUS_LABEL_KEY: Record<Exclude<IslandStatus, "idle">, string> = {
  streaming: "island.switcher.status.streaming",
  attention: "island.hint.attention",
  unread: "island.switcher.status.unread",
};
export const ISLAND_ROW_STATUS_CLASS = "flex shrink-0 items-center gap-1 text-micro text-fg-muted";
export const ISLAND_ROW_STATUS_DOT_BASE_CLASS = "h-1.5 w-1.5 rounded-full";
