/**
 * 「要我处理」分组与侧栏角标的常量。标题栏「待办」按钮和它的快捷面板已去掉（用户 11-15 定，待办并进
 * 「消息」），分组逻辑（quickPanelLogic）仍被消息中心的待办条目和待办页列表使用。
 * 名字里带 TODO_QUICK 的两个按钮样式是原快捷面板留下的，待办页的行内按钮还在引用，所以保留原名。
 * 面板自己的骨架、内容区、分组标题、底栏、链接样式已随标题栏「待办」「定时」两个面板删掉。
 */

/**
 * 「要我处理」的七类，顺序即「现在在等谁」（设计稿 v2 第三节）。`check`（v13）：同事派给我、Agent 已
 * 交付、我还没交回，从「待验收」里拆出来，检查后走「交回」。`declined`（用户 11-16 定）：我派给同事、
 * 对方拒绝了，任务回到我手上，要我改派或自己做（见 `colleague/assignerStatus`）。消息中心的待办条目
 * 仍按这七类分；待办页的列表和看板不把 `declined` 单列成组，行并在「待接受」里（用户 11-19 定，
 * 见 `list/constants` 的 `MERGED_QUICK_GROUP`）。
 */
export const QUICK_GROUPS = [
  "intake",
  "answer",
  "approve",
  "failed",
  "declined",
  "check",
  "review",
] as const;
export type QuickGroupId = (typeof QUICK_GROUPS)[number];

/** 每类最多列几条；要看全部去待办页。 */
export const QUICK_GROUP_LIMIT = 3;

/** 侧栏导航里待办任务页的 id（与 `SidebarTab` 的 `"issues"` 一致）。 */
export const ISSUES_NAV_ID = "issues";

/** 行内操作：「接入」是主操作用品牌色，其余是普通文字按钮。 */
export const TODO_QUICK_ACTION_CLASS =
  "shrink-0 rounded-md px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";
export const TODO_QUICK_PRIMARY_ACTION_CLASS =
  "shrink-0 rounded-md bg-brand px-2 py-1 text-caption font-medium text-on-accent transition-colors hover:bg-brand-hover disabled:opacity-50";

/** i18n key 前缀（namespace 同任务页 `pages`）。 */
export const QUICK_I18N_PREFIX = "issues.quick";
