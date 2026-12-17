/**
 * 任务详情弹窗（详情稿 v13）各件共用的常量：测试标记、文案 key、样式。
 * 任务域的 `issues/constants.ts` 已到行数上限，详情相关的都放这里。
 */
import type { IssueStatus } from "../../../generated/commands";

export const DETAIL_TEST_ID = {
  status: "issue-detail-status",
  origin: "issue-detail-origin",
  card: "issue-detail-card",
  execThread: "issue-detail-exec-thread",
  delivery: "issue-detail-delivery",
  returnReason: "issue-detail-return-reason",
  side: "issue-detail-side",
  people: "issue-detail-people",
  assigner: "issue-detail-assigner",
  reviewer: "issue-detail-reviewer",
  source: "issue-detail-source",
  mandate: "issue-detail-mandate",
  actions: "issue-detail-actions",
  form: "issue-detail-action-form",
  formInput: "issue-detail-action-input",
} as const;

const PREFIX = "issues.detail";
export const DETAIL_KEY = {
  originAssigned: `${PREFIX}.origin.assigned`,
  originOwn: `${PREFIX}.origin.own`,
  assigner: `${PREFIX}.assigner`,
  reviewer: "issues.field.reviewer",
  reviewerSelf: "issues.assignee.self",
  reviewerAgent: `${PREFIX}.reviewerAgent`,
  source: `${PREFIX}.source`,
  sourceManual: "issues.list.source.manual",
  sourceSelf: "issues.list.source.self",
  someone: "issues.colleague.assigner.someone",
  delivery: `${PREFIX}.delivery`,
  returnReason: "issues.colleague.panel.returnReason",
  tier: "issues.field.tier",
  noMandate: `${PREFIX}.noMandate`,
  revoked: `${PREFIX}.revoked`,
  actorSelf: "issues.assigneePop.group.self",
  actorAgent: "issues.list.assignee.agent",
  formReply: `${PREFIX}.form.reply`,
  formStop: `${PREFIX}.form.stop`,
  formClose: `${PREFIX}.form.close`,
  formResume: `${PREFIX}.form.resume`,
  formRequired: `${PREFIX}.form.required`,
  formOptional: `${PREFIX}.form.optional`,
  outcome: `${PREFIX}.outcome`,
  cancel: "issues.action.cancel",
} as const;

/** 历史条目的 `actor`，同宿主 `issues::constants` 的 `HISTORY_ACTOR_*`。 */
export const HISTORY_ACTOR = {
  self: "self",
  agentPrefix: "agent:",
  colleaguePrefix: "colleague:",
} as const;
/** 宿主「交付」历史的种类（`history_kind::SUBMITTED`），正文是 Agent 写的交付说明。 */
export const HISTORY_KIND_SUBMITTED = "submitted";
/** Agent 交付之后的状态：这几种状态下才显示交付说明（打回重做期间不显示上一轮的）。 */
export const DELIVERED_STATUSES: readonly IssueStatus[] = [
  "awaiting_review",
  "awaiting_agent_review",
  "ended",
];

/** 标题旁状态标签的底色：等我处理的用提示色，卡住、投递失败用警示色，其余灰底。 */
export type DetailStatusTone = "info" | "warning" | "neutral";
export const DETAIL_STATUS_TONE: Readonly<Record<IssueStatus, DetailStatusTone>> = {
  delivery_failed: "warning",
  awaiting_answer: "info",
  awaiting_review: "info",
  stuck: "warning",
  awaiting_agent_review: "neutral",
  queued: "neutral",
  running: "neutral",
  idle: "neutral",
  ended: "neutral",
};
export const DETAIL_STATUS_TONE_CLASS: Readonly<Record<DetailStatusTone, string>> = {
  info: "bg-info-soft text-info",
  warning: "bg-warning-soft text-warning",
  neutral: "bg-surface-hover text-fg-secondary",
};
export const DETAIL_STATUS_CLASS =
  "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-caption font-medium";
export const DETAIL_ORIGIN_CLASS = "shrink-0 whitespace-nowrap text-caption text-fg-muted";

/** 标题栏里的图标按钮，与上一条 / 下一条 / 关闭同一尺寸。 */
export const DETAIL_ICON_BUTTON_CLASS =
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary disabled:pointer-events-none disabled:opacity-40";
export const DETAIL_ICON_SIZE = 16;

/** 左侧正文：一张卡片分三段（描述 / 验收标准 / 关联），卡片下是交付说明。 */
export const DETAIL_MAIN_SCROLL_CLASS = "min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5";
export const DETAIL_CARD_CLASS =
  "divide-y divide-line rounded-lg border border-line bg-surface-hover px-5 py-1";
export const DETAIL_CARD_SECTION_CLASS = "py-3";
export const DETAIL_SECTION_TITLE_CLASS =
  "flex min-h-7 items-center gap-2 text-caption font-medium text-fg-muted";
export const DETAIL_BODY_TEXT_CLASS = "whitespace-pre-wrap break-words text-body text-fg";
export const DETAIL_NOTE_CLASS = "px-5";
export const DETAIL_NOTE_TIME_CLASS = "font-normal tabular-nums text-fg-subtle";

/** 右栏：分组之间一条分割线，组内每行「标签 + 值」，标签宽度与 `IssueProperties` 一致。 */
export const DETAIL_SIDE_CLASS =
  "flex shrink-0 flex-col overflow-hidden border-l border-line bg-surface-elevated";
export const DETAIL_SIDE_SCROLL_CLASS = "min-h-0 flex-1 divide-y divide-line overflow-y-auto px-5";
export const DETAIL_GROUP_CLASS = "space-y-0.5 py-3";
export const DETAIL_ROW_CLASS = "flex min-h-7 items-center gap-3";
export const DETAIL_ROW_LABEL_CLASS = "w-20 shrink-0 text-caption text-fg-muted";
export const DETAIL_ROW_VALUE_CLASS =
  "flex min-w-0 flex-1 flex-wrap items-center gap-2 text-caption text-fg-secondary";
export const DETAIL_AVATAR_CLASS =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-active text-micro font-medium text-fg-secondary";
export const DETAIL_TEXT_BUTTON_CLASS =
  "text-caption hover:underline disabled:cursor-not-allowed disabled:opacity-50";

/** 右栏底部的操作区，高度与左侧步骤条对齐。 */
export const DETAIL_ACTIONS_CLASS = "shrink-0 space-y-2 border-t border-line px-5 py-3";
export const DETAIL_ACTION_ROW_CLASS = "flex min-h-8 flex-wrap items-center gap-2";
/** 操作按钮比通用的高一档（32px）。 */
export const DETAIL_ACTION_BUTTON_CLASS = "h-8 px-3";
export const DETAIL_FORM_LABEL_CLASS = "block text-caption leading-5 text-fg-muted";
export const DETAIL_FORM_SELECT_CLASS =
  "w-full rounded-md border border-line bg-surface px-2 py-1 text-caption text-fg outline-none transition-colors focus:border-brand-400 disabled:cursor-not-allowed disabled:opacity-50";
export const DETAIL_FORM_ROWS = 3;
