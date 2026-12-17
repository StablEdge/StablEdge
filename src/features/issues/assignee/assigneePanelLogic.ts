/**
 * 负责人面板的纯逻辑：面板里有哪些类别、打开时的草稿、草稿能不能确定、确定后的新值，以及
 * 「当前工作区」与右栏「工作区 · 模型」小字要用的查找。不碰 store、i18n 与 IPC，便于单测。
 */
import type { IssueLink, IssueRecord } from "../../../generated/commands";
import { applyColleaguePick, type AssigneeValue, type ColleaguePick } from "../assigneeValue";
import { TASK_REASON_CODE } from "../colleague/cancelReason";
import { COLLEAGUE_ROLE } from "../colleague/constants";
import { colleagueInfoOf } from "../colleague/kindGuards";
import { PICKER_OPTION_ID, type PickerGroupKey } from "./constants";
import {
  PANEL_DEFAULT_MODEL_VALUE,
  PANEL_KINDS,
  PANEL_KINDS_OF_GROUP,
  PANEL_NO_WORKSPACE_KEY,
  PANEL_SOURCE_LINK_KIND,
  type PanelKind,
} from "./panelConstants";
import { applyAssigneeOption, threadOptionId } from "./pickerOptions";

/** 面板打开后、按「确定」前的选择；工作区 / 模型只对「新对话」有意义。 */
export interface PanelDraft {
  kind: PanelKind;
  /** 「已有对话」选中的对话；空串表示还没选。 */
  threadId: string;
  colleague: ColleaguePick | null;
  /** 新对话放进哪个工作区；`PANEL_NO_WORKSPACE_KEY` 表示不归入工作区。 */
  workspaceUuid: string;
  /** 新对话用的模型；`PANEL_DEFAULT_MODEL_VALUE` 表示沿用窗口默认模型。 */
  modelKey: string;
}

export interface PanelWorkspace {
  uuid: string;
  name: string;
}

export interface PanelThreadRef {
  id: string;
  workspaceUuid?: string | null;
}

export interface PanelModel {
  key: string;
  label: string;
  displayName: string;
}

/** 调用方给的分组 → 面板里显示的类别（按面板顺序）；「同事」另受总开关控制。 */
export function panelKinds(
  groups: readonly PickerGroupKey[],
  colleagueEnabled: boolean,
): PanelKind[] {
  return PANEL_KINDS.filter(
    (kind) =>
      groups.some((group) => PANEL_KINDS_OF_GROUP[group].includes(kind)) &&
      (kind !== "colleague" || colleagueEnabled),
  );
}

export function kindOfValue(value: AssigneeValue): PanelKind {
  return value.colleague ? "colleague" : value.assignee;
}

export interface DraftDefaults {
  /** 新对话默认放进的工作区（当前工作区）；没有时不归入工作区。 */
  workspaceUuid: string | null;
  /** 打开时先选中的类别（看板派单默认「新对话」）；不在面板里时按当前值。 */
  initialKind?: PanelKind;
  /** 当前负责的同事已离开企业：草稿里不预选他，免得一点「确定」又派给他。 */
  colleagueLeft?: boolean;
}

function openingKind(
  current: PanelKind,
  kinds: readonly PanelKind[],
  preferred: PanelKind | undefined,
): PanelKind {
  if (preferred && kinds.includes(preferred)) return preferred;
  if (kinds.includes(current)) return current;
  return kinds[0] ?? current;
}

/** 打开面板时的草稿：类别按 `initialKind` → 当前值 → 第一个类别；其余字段从当前值带出。 */
export function initialDraft(
  value: AssigneeValue,
  kinds: readonly PanelKind[],
  defaults: DraftDefaults,
): PanelDraft {
  const workspace =
    value.workspaceUuid !== undefined ? value.workspaceUuid : defaults.workspaceUuid;
  return {
    kind: openingKind(kindOfValue(value), kinds, defaults.initialKind),
    threadId: value.assignee === "existingThread" && !value.colleague ? value.assigneeThread : "",
    colleague: defaults.colleagueLeft ? null : (value.colleague ?? null),
    workspaceUuid: workspace ?? PANEL_NO_WORKSPACE_KEY,
    modelKey: value.modelKey ?? PANEL_DEFAULT_MODEL_VALUE,
  };
}

/**
 * 我派出的任务里，负责的同事已离开企业：UB 以 `member_left` 收回了这条派任务。
 * 稿里没画离职成员，口径与派任务历史里的取消原因一致。
 */
export function colleagueLeftOf(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return info?.role === COLLEAGUE_ROLE.assigner && info.reasonCode === TASK_REASON_CODE.memberLeft;
}

/** 「确定」可点：已有对话要选了对话，同事要选了人。 */
export function draftComplete(draft: PanelDraft): boolean {
  if (draft.kind === "existingThread") return Boolean(draft.threadId);
  if (draft.kind === "colleague") return Boolean(draft.colleague?.userUuid);
  return true;
}

function withoutPlacement(value: AssigneeValue): AssigneeValue {
  const base = { ...value };
  delete base.workspaceUuid;
  delete base.modelKey;
  return base;
}

/**
 * 草稿 → 新值。工作区 / 模型只挂在「新对话」上（宿主对已有对话带模型会拒绝）；其余类别沿用旧弹出层的
 * 换算（选已有对话时与验收对话撞了清掉验收对话，选同事时验收人固定本人）。
 */
export function valueOfDraft(value: AssigneeValue, draft: PanelDraft): AssigneeValue {
  const base = withoutPlacement(value);
  switch (draft.kind) {
    case "colleague":
      return draft.colleague ? applyColleaguePick(base, draft.colleague) : base;
    case "self":
      return applyAssigneeOption(base, PICKER_OPTION_ID.self);
    case "existingThread":
      return draft.threadId ? applyAssigneeOption(base, threadOptionId(draft.threadId)) : base;
    case "newThread":
      return {
        ...applyAssigneeOption(base, PICKER_OPTION_ID.newThread),
        workspaceUuid: draft.workspaceUuid || null,
        modelKey: draft.modelKey || null,
      };
  }
}

/** 只认登记过的工作区：对话记着的工作区可能已被删掉。 */
export function workspaceNameOf(
  uuid: string | null | undefined,
  workspaces: readonly PanelWorkspace[],
): string | null {
  if (!uuid) return null;
  return workspaces.find((workspace) => workspace.uuid === uuid)?.name ?? null;
}

/**
 * 面板里的「当前工作区」：任务相关对话（执行对话、来源对话）里第一个落在已登记工作区的；
 * 都没有时用窗口当前打开的项目；再没有就是 null（新对话默认不归入工作区）。
 */
export function currentWorkspaceOf(
  contextThreadIds: readonly string[],
  threads: readonly PanelThreadRef[],
  workspaces: readonly PanelWorkspace[],
  activeUuid: string | null | undefined,
): string | null {
  for (const id of contextThreadIds) {
    const uuid = threads.find((thread) => thread.id === id)?.workspaceUuid;
    if (uuid && workspaceNameOf(uuid, workspaces) !== null) return uuid;
  }
  return activeUuid && workspaceNameOf(activeUuid, workspaces) !== null ? activeUuid : null;
}

/** 任务相关的对话：执行对话在前，再是没被删掉的来源对话链接。 */
export function issueContextThreadIds(
  issue: Pick<IssueRecord, "assigneeThreadId">,
  links: readonly IssueLink[],
): string[] {
  const linked = links
    .filter((link) => link.kind === PANEL_SOURCE_LINK_KIND && !link.deleted)
    .map((link) => link.value);
  const ids = issue.assigneeThreadId ? [issue.assigneeThreadId, ...linked] : linked;
  return [...new Set(ids)];
}

/** 某条对话所在工作区的名字；不在已登记工作区里为 null。 */
export function threadWorkspaceName(
  threadId: string,
  threads: readonly PanelThreadRef[],
  workspaces: readonly PanelWorkspace[],
): string | null {
  const uuid = threads.find((thread) => thread.id === threadId)?.workspaceUuid;
  return workspaceNameOf(uuid, workspaces);
}

/** 模型的显示名：展示名 → 名称 → key；不在模型列表里为 null。 */
export function modelNameOf(
  models: readonly PanelModel[],
  key: string | null | undefined,
): string | null {
  if (!key) return null;
  const model = models.find((candidate) => candidate.key === key);
  return model ? modelDisplayName(model) : null;
}

export function modelDisplayName(model: PanelModel): string {
  return model.displayName || model.label || model.key;
}

/**
 * 新建任务时新对话放进哪个工作区：面板里明确选过（含「不归入工作区」）就用选的，
 * 没打开过面板时沿用原来的口径（当前对话所在的工作区）。
 */
export function newThreadTarget(value: AssigneeValue, fallback: string | null): string | null {
  return value.workspaceUuid !== undefined ? value.workspaceUuid : fallback;
}

/** 窗口当前对话所在的工作区（新建任务的老口径）；没有当前对话时为 null。 */
export function activeWorkspaceOf(state: {
  threads: readonly PanelThreadRef[];
  activeThreadId: string | null | undefined;
}): string | null {
  const { threads, activeThreadId } = state;
  return threads.find((thread) => thread.id === activeThreadId)?.workspaceUuid ?? null;
}
