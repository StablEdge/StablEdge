/**
 * 弹出层的选项模型与纯函数：选项分组、搜索过滤、键盘高亮移动，以及负责人 / 验收人值与选项 id
 * 之间的换算。文字由调用方传入，便于单测；唯一例外是对话标题与侧栏同一套兜底（空标题显示「新对话」）。
 */
import { namesMatch } from "../../../entities/person";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { applyColleaguePick, type AssigneeValue, type ColleaguePick } from "../assigneeValue";
import {
  PICKER_COLLEAGUE_ID_PREFIX,
  PICKER_GROUPS,
  PICKER_OPTION_ID,
  PICKER_THREAD_ID_PREFIX,
  PICKER_THREAD_LIMIT,
  type PickerGroupKey,
} from "./constants";

export interface PickerOption {
  id: string;
  group: PickerGroupKey;
  label: string;
  hint?: string;
  /** 为 true 的选项（已有对话）不搜索时只列前若干条。 */
  limited?: boolean;
  /** 已由后端按关键词搜过（同事搜索结果），本地不再按名字过滤。 */
  searched?: boolean;
  /** 本地过滤额外匹配的名字（同事的真名、昵称、用户名，Q-315），不显示。 */
  keywords?: readonly string[];
}

export interface PickerGroup {
  key: PickerGroupKey;
  title: string;
  note?: string;
  /** 该组没有选项时显示的空态；不给则整组不显示。 */
  emptyText?: string;
  /** 该组的错误提示（如同事搜索失败），显示在组标题下。 */
  alert?: string;
}

export interface PickerThread {
  id: string;
  title: string;
}

/** 按搜索词过滤（不区分大小写，匹配名字、提示或额外名字），未搜索时受限选项只留前若干条。 */
export function visibleOptions(
  options: readonly PickerOption[],
  query: string,
  limit = PICKER_THREAD_LIMIT,
): PickerOption[] {
  if (query.trim()) {
    return options.filter(
      (option) =>
        option.searched ||
        namesMatch([`${option.label} ${option.hint ?? ""}`, ...(option.keywords ?? [])], query),
    );
  }
  let limited = 0;
  return options.filter((option) => !option.limited || limited++ < limit);
}

/** 按分组顺序重排，键盘上下移动与显示顺序一致。 */
export function orderByGroups(
  options: readonly PickerOption[],
  groups: readonly PickerGroup[],
): PickerOption[] {
  return groups.flatMap((group) => options.filter((option) => option.group === group.key));
}

/** 键盘移动高亮：到头循环；列表为空时为 -1。 */
export function moveIndex(current: number, delta: number, count: number): number {
  if (count === 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return (current + delta + count) % count;
}

export function threadOptionId(threadId: string): string {
  return `${PICKER_THREAD_ID_PREFIX}${threadId}`;
}

export function threadIdOf(optionId: string): string | null {
  return optionId.startsWith(PICKER_THREAD_ID_PREFIX)
    ? optionId.slice(PICKER_THREAD_ID_PREFIX.length)
    : null;
}

export function threadOptions(
  threads: readonly PickerThread[],
  hint: string,
  exclude: readonly string[] = [],
): PickerOption[] {
  return threads
    .filter((thread) => !exclude.includes(thread.id))
    .map((thread) => ({
      id: threadOptionId(thread.id),
      group: "agent",
      label: resolveThreadDisplayTitle(thread.title),
      hint,
      limited: true,
    }));
}

export function colleagueOptionId(userUuid: string): string {
  return `${PICKER_COLLEAGUE_ID_PREFIX}${userUuid}`;
}

/**
 * 「同事」组的选项（Q175-D6，只在同事开关打开时由弹出层给出）。`searched` 为 true 表示这批是
 * 后端按关键词搜出来的，本地不再过滤。
 */
export function colleagueOptions(
  colleagues: readonly ColleaguePick[],
  searched = false,
): PickerOption[] {
  return colleagues
    .filter((colleague) => colleague.userUuid)
    .map((colleague) => ({
      id: colleagueOptionId(colleague.userUuid),
      group: "colleague",
      label: colleague.display,
      limited: true,
      ...(colleague.searchNames ? { keywords: colleague.searchNames } : {}),
      ...(searched ? { searched } : {}),
    }));
}

/** 当前负责人对应的选项 id；选了「已有对话」却还没选对话时为 null。 */
export function assigneeOptionId(value: AssigneeValue): string | null {
  if (value.colleague) return colleagueOptionId(value.colleague.userUuid);
  if (value.assignee === "self") return PICKER_OPTION_ID.self;
  if (value.assignee === "newThread") return PICKER_OPTION_ID.newThread;
  return value.assigneeThread ? threadOptionId(value.assigneeThread) : null;
}

/**
 * 选中一个负责人选项后的新值；验收对话与新负责对话撞了时清掉验收对话。
 * 同事选项要从 `options` 里取显示名；选了自己 / Agent 时清掉之前选的同事。
 */
export function applyAssigneeOption(
  value: AssigneeValue,
  optionId: string,
  options: readonly PickerOption[] = [],
): AssigneeValue {
  if (optionId.startsWith(PICKER_COLLEAGUE_ID_PREFIX)) {
    const option = options.find((candidate) => candidate.id === optionId);
    const userUuid = optionId.slice(PICKER_COLLEAGUE_ID_PREFIX.length);
    return option && userUuid
      ? applyColleaguePick(value, { userUuid, display: option.label })
      : value;
  }
  const base = value.colleague ? { ...value, colleague: null } : value;
  if (optionId === PICKER_OPTION_ID.self) return { ...base, assignee: "self", assigneeThread: "" };
  if (optionId === PICKER_OPTION_ID.newThread) {
    return { ...base, assignee: "newThread", assigneeThread: "" };
  }
  const threadId = threadIdOf(optionId);
  if (!threadId) return value;
  const reviewerThread = base.reviewerThread === threadId ? "" : base.reviewerThread;
  return { ...base, assignee: "existingThread", assigneeThread: threadId, reviewerThread };
}

export function reviewerOptionId(value: AssigneeValue): string | null {
  if (value.reviewer === "human") return PICKER_OPTION_ID.human;
  return value.reviewerThread ? threadOptionId(value.reviewerThread) : null;
}

export function applyReviewerOption(value: AssigneeValue, optionId: string): AssigneeValue {
  if (optionId === PICKER_OPTION_ID.human)
    return { ...value, reviewer: "human", reviewerThread: "" };
  const threadId = threadIdOf(optionId);
  return threadId ? { ...value, reviewer: "agent", reviewerThread: threadId } : value;
}

/** 分组是否显示：有选项，或给了空态文字。 */
export function shownGroups(
  groups: readonly PickerGroup[],
  options: readonly PickerOption[],
): PickerGroup[] {
  return groups.filter(
    (group) =>
      PICKER_GROUPS.includes(group.key) &&
      (group.emptyText !== undefined || options.some((option) => option.group === group.key)),
  );
}
