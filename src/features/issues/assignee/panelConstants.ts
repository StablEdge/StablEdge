/**
 * 负责人面板（v13 稿 d）的常量：先选类别（我自己 / Agent · 新对话 / Agent · 已有对话 / 同事），
 * 选中的类别在原位展开；新对话可选工作区和模型，已有对话按工作区分组。
 */
import type { PickerGroupKey } from "./constants";

/** 面板里的四个类别，顺序即显示顺序（与稿一致）。 */
export const PANEL_KINDS = ["self", "newThread", "existingThread", "colleague"] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

/** 调用方沿用旧弹出层的三组口径（`groups`），每组对应面板里的哪些类别。 */
export const PANEL_KINDS_OF_GROUP: Record<PickerGroupKey, readonly PanelKind[]> = {
  self: ["self"],
  agent: ["newThread", "existingThread"],
  colleague: ["colleague"],
};

/** 每个工作区分组不展开全部时先列的最近对话数。 */
export const PANEL_THREAD_PREVIEW = 3;
/** 「不归入工作区」的分组键与下拉值（工作区 uuid 不会是空串）。 */
export const PANEL_NO_WORKSPACE_KEY = "";
/** 模型下拉里「默认」一项的值：不传 `modelKey`，由宿主沿用窗口默认模型。 */
export const PANEL_DEFAULT_MODEL_VALUE = "";
/** 任务关联里表示来源对话的链接类型（`LinkKind`）。 */
export const PANEL_SOURCE_LINK_KIND = "thread";

/** lucide 图标尺寸（px）：chip 主图标与小箭头。 */
export const PANEL_ICON_SIZE = 14;
export const PANEL_CARET_SIZE = 12;

export const ASSIGNEE_PANEL_TEST_ID = {
  chip: "assignee-chip",
  panel: "assignee-panel",
  placement: "assignee-placement",
  workspaceSelect: "assignee-panel-workspace",
  modelSelect: "assignee-panel-model",
  threadSearch: "assignee-panel-thread-search",
  colleagueSearch: "assignee-panel-colleague-search",
  confirm: "assignee-panel-confirm",
  cancel: "assignee-panel-cancel",
  group: "assignee-panel-group",
  more: "assignee-panel-more",
  colleagueLeft: "assignee-colleague-left",
  chipNote: "assignee-chip-note",
} as const;

/** 面板新增文案；能复用的旧 key（我自己、同事、搜索对话、取消等）直接用旧的。 */
export const ASSIGNEE_PANEL_KEY = {
  title: "issues.assigneePanel.title",
  kind: {
    newThread: "issues.assigneePanel.kind.newThread",
    existingThread: "issues.assigneePanel.kind.existingThread",
  },
  workspace: "issues.assigneePanel.workspace",
  model: "issues.assigneePanel.model",
  noWorkspace: "issues.assigneePanel.noWorkspace",
  unassignedGroup: "issues.assigneePanel.unassignedGroup",
  currentWorkspace: "issues.assigneePanel.currentWorkspace",
  modelDefault: "issues.assigneePanel.modelDefault",
  defaultModel: "issues.assigneePanel.defaultModel",
  searchColleagues: "issues.assigneePanel.searchColleagues",
  more: "issues.assigneePanel.more",
  noThreads: "issues.assigneePanel.noThreads",
  confirm: "issues.assigneePanel.confirm",
  placement: "issues.assigneePanel.placement",
} as const;

/** 复用的旧文案。 */
export const ASSIGNEE_PANEL_REUSED_KEY = {
  chipLabel: "issues.assigneePop.assignee",
  self: "issues.assignee.self",
  colleague: "issues.assigneePop.group.colleague",
  newThreadValue: "issues.assigneePop.newThread",
  pickThread: "issues.create.pickThread",
  searchThreads: "issues.assigneePop.search",
  noMatch: "issues.assigneePop.noMatch",
  colleagueNote: "issues.assigneePop.colleagueNote",
  colleagueEmpty: "issues.assigneePop.colleagueEmpty",
  colleagueSearchFailed: "issues.assigneePop.colleagueSearchFailed",
  cancel: "issues.action.cancel",
  /** 稿里没画离职成员，沿用白名单里已有的「已离开企业」。 */
  colleagueLeft: "issues.allowlist.left.gone",
} as const;
