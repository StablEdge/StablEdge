/**
 * 统一列表（Q175 ①，设计稿 v3 第二节）的常量：三个视图、按「在等谁」的 9 组、各视图含哪些组。
 * 前六组取自 `QUICK_GROUPS`（同一组 id、同一顺序），计数口径一致；其中「被拒绝」那一类不单列成组，
 * 并进「待接受」（用户 11-19 定）。
 */
import type { IssueStatus } from "../../../generated/commands";
import { BUILD_CAPS } from "../../../platform/buildFlavor";
import { PAGE_CONTENT_WIDTH_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { QUICK_GROUPS, type QuickGroupId } from "../quick/constants";

/** 不单列成组的那一类：我派给同事、被拒绝后退回的任务，行并在「待接受」组里（见 `issueGroupKey`）。 */
export const MERGED_QUICK_GROUP = "declined" satisfies QuickGroupId;
type NeedsMeListGroup = Exclude<QuickGroupId, typeof MERGED_QUICK_GROUP>;
const NEEDS_ME_GROUPS = QUICK_GROUPS.filter(
  (id): id is NeedsMeListGroup => id !== MERGED_QUICK_GROUP,
);

/**
 * 「待接受」组和「我派出去的」页签只在有用户后端的形态里有；StablEdge Me 里都不显示，计数也不算
 *（用户 12-14 定）。团队版不变。
 */
export const TEAM_TASK_LANES = BUILD_CAPS.UB_SERVICES;

/** 空态卡片里放不放蓝色「新建任务」：Me 不放，全窗只留右上角那一个主按钮（维护者 12-14 定）。 */
export const EMPTY_STATE_CREATE = BUILD_CAPS.UB_SERVICES;

/** 9 组，顺序即「现在在等谁」：待接受 → 等你回答 → 等你批准 → 没送到 → 待检查 → 待验收 → 进行中 → 未开始 → 已完成。 */
export const ISSUE_LIST_GROUPS = [...NEEDS_ME_GROUPS, "doing", "todo", "done"] as const;
export type IssueListGroupKey = (typeof ISSUE_LIST_GROUPS)[number];

/** 「要我处理」= 前六组；计数也只算这六组（与标题栏同一口径，被拒绝退回的数在「待接受」里）。 */
/** 待接受那一组的 key（行来自 intakeStore、待接受的派任务，和被拒绝退回的任务）。 */
export const INTAKE_GROUP: IssueListGroupKey = "intake";

export const NEEDS_ME_LIST_GROUPS: readonly IssueListGroupKey[] = TEAM_TASK_LANES
  ? NEEDS_ME_GROUPS
  : NEEDS_ME_GROUPS.filter((key) => key !== INTAKE_GROUP);
export const DONE_GROUP: IssueListGroupKey = "done";
export const DOING_GROUP: IssueListGroupKey = "doing";
export const TODO_GROUP: IssueListGroupKey = "todo";

/** 不属于前七组的任务按派生状态落到哪组：空闲叫「未开始」，结束进「已完成」，其余（排队、执行、Agent 验收中）是「进行中」。 */
export const IDLE_STATUSES: readonly IssueStatus[] = ["idle"];
export const ENDED_STATUSES: readonly IssueStatus[] = ["ended"];

/** 页面顶部只有三个视图（Me 没有「我派出去的」），默认「总览」。 */
const ALL_ISSUE_LIST_VIEWS = ["overview", "sent", "done"] as const;
export type IssueListView = (typeof ALL_ISSUE_LIST_VIEWS)[number];
export const ISSUE_LIST_VIEWS: readonly IssueListView[] = TEAM_TASK_LANES
  ? ALL_ISSUE_LIST_VIEWS
  : ALL_ISSUE_LIST_VIEWS.filter((view) => view !== "sent");
export const DEFAULT_ISSUE_LIST_VIEW: IssueListView = "overview";

/** 本形态没有的视图（Me 收到团队版的 "sent" 请求等）回落到总览。 */
export function normalizeIssueListView(view: IssueListView): IssueListView {
  return ISSUE_LIST_VIEWS.includes(view) ? view : DEFAULT_ISSUE_LIST_VIEW;
}

/**
 * 各视图包含的组：总览 = 未完成的全部（待接入是第一组）；我派出去的 = 本人派出的任务，已结束的落在
 * 排最后的「已完成」组，派出方能看到结果；已完成 = 最后一组。组的收起状态按组 key 存，各视图共用。
 */
export const VIEW_GROUPS: Readonly<Record<IssueListView, readonly IssueListGroupKey[]>> = {
  overview: ISSUE_LIST_GROUPS.filter(
    (key) => key !== DONE_GROUP && (TEAM_TASK_LANES || key !== INTAKE_GROUP),
  ),
  sent: ISSUE_LIST_GROUPS.filter((key) => key !== INTAKE_GROUP),
  done: [DONE_GROUP],
};

/**
 * 空组不显示（v3 第二节交互稿）；例外是总览里的「待接入」：组头上挂着「只看待处理 / 显示全部」
 * 「立即拉取」，空了也要留着，入口才不会消失。
 */
export const ALWAYS_SHOWN_GROUPS: Readonly<Record<IssueListView, readonly IssueListGroupKey[]>> = {
  overview: TEAM_TASK_LANES ? [INTAKE_GROUP] : [],
  sent: [],
  done: [],
};

/** 「我派出去的」里排除的负责人：本人自己做的不算派出去（派发人见 `IssueRecord.dispatchedBySelf`）。 */
export const SELF_ASSIGNEE = "self";

/** 有组头说明的组（v3 交互稿里的灰字）。 */
export const GROUPS_WITH_HINT: readonly IssueListGroupKey[] = [
  "intake",
  "answer",
  "approve",
  "failed",
];

/** 组头图标借用状态图标：每组取一种代表状态；待接入另画虚线圈。 */
export const GROUP_GLYPH_STATUS: Readonly<Partial<Record<IssueListGroupKey, IssueStatus>>> = {
  answer: "awaiting_answer",
  approve: "stuck",
  failed: "delivery_failed",
  check: "awaiting_review",
  review: "awaiting_review",
  doing: "running",
  todo: "idle",
  done: "ended",
};

/** i18n key 前缀（namespace 同任务页 `pages`）。 */
export const ISSUE_LIST_I18N_PREFIX = "issues.list";

/** 加载中的骨架行数与各行标题宽度（v3 交互稿 9 行）。 */
export const ISSUE_LIST_SKELETON_WIDTHS = [
  "w-5/12",
  "w-4/12",
  "w-6/12",
  "w-3/12",
  "w-5/12",
  "w-4/12",
  "w-6/12",
  "w-5/12",
  "w-3/12",
] as const;

/** 行、表头、组头、骨架、空态的样式全部在 `shared/ui/dataList`（同 MCP 表格），列宽在 `tableColumns`。 */
/** 列表整体限宽居中：宽屏上类型 / 负责人 / 时间不会被甩到最右边（用户 11-05 F4；公共常量，对话定时页同值）。 */
export const ISSUE_LIST_WIDTH_CLASS = PAGE_CONTENT_WIDTH_CLASS;
/** 组头的展开箭头尺寸（与详情弹窗导航图标同一档）。 */
export const ISSUE_LIST_CHEVRON_SIZE = 14;
/** 待接入页（`IntakePanel`）顶部操作区的排布；列表组头改用 dataList 的组头常量。 */
export const ISSUE_LIST_GROUP_HEAD_ACTIONS_CLASS = "ml-auto flex shrink-0 items-center gap-1";
export const ISSUE_LIST_GROUP_HEAD_ICON_BUTTON_CLASS =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-active hover:text-fg focus-visible:bg-surface-active focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50";
export const ISSUE_LIST_GROUP_HEAD_TEXT_BUTTON_CLASS =
  "inline-flex h-6 shrink-0 items-center rounded-md px-2 text-caption text-fg-muted transition-colors hover:bg-surface-active hover:text-fg focus-visible:bg-surface-active focus-visible:outline-none";
/** 组头操作图标尺寸（同展开箭头一档）。 */
export const ISSUE_LIST_GROUP_HEAD_ICON_SIZE = ISSUE_LIST_CHEVRON_SIZE;
/** 拉取中的刷新图标转圈（减少动态效果时不转）。 */
export const ISSUE_LIST_GROUP_HEAD_SPIN_CLASS = "animate-spin reduce-motion:animate-none";
