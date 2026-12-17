/**
 * 统一列表的搜索与筛选（纯函数，Q175 D1b）：关键词匹配标题、来源、负责人，另按来源 / 状态组 /
 * 负责人筛。入参与 `groupRows` 的行结构兼容，分组之前先过这里。不碰 store、i18n 与 IPC——
 * 来源名、负责人名这类要翻译或查对话名的文字由调用方经 `searchText` 传进来。
 * 待办历史的结论 / 方向 / 对方 / 截止也存在这里（同一个「清空」），匹配在 `historyFacets`。
 */
import type { AssigneeKind } from "../../../generated/commands";
import { platformSpecOf } from "../platformSource";
import type { IssueListGroupKey } from "./constants";
import type {
  DirectionFilterKey,
  DueFilterKey,
  OutcomeFilterKey,
  RecordFilterKey,
} from "./historyFacetConstants";
import {
  EXTERNAL_SOURCE_TAG,
  FILTER_ALL,
  ISSUE_FILTER_QUERY_MAX_CHARS,
  ISSUE_FILTER_TOKEN_SPLIT,
  SOURCE_TAG_KEYS,
  SOURCE_TAG_OF,
  UNASSIGNED_FILTER_KEY,
  type AssigneeFilterKey,
  type FilterAll,
  type SourceTagKey,
} from "./filterConstants";

export interface IssueFilterState {
  query: string;
  source: SourceTagKey | FilterAll;
  group: IssueListGroupKey | FilterAll;
  assignee: AssigneeFilterKey | FilterAll;
  /** 以下见 `historyFacets`：结论 / 方向 / 对方只在「已结束」，截止只在「总览」。 */
  /** 结论和记录类（派出未成）共用一个单选。 */
  outcome: OutcomeFilterKey | RecordFilterKey | FilterAll;
  direction: DirectionFilterKey | FilterAll;
  /** 对方名字；null = 全部（名字本身可能就是任意字符串，不用 `FILTER_ALL`）。 */
  peer: string | null;
  due: DueFilterKey | FilterAll;
}

export const EMPTY_ISSUE_FILTER: IssueFilterState = {
  query: "",
  source: FILTER_ALL,
  group: FILTER_ALL,
  assignee: FILTER_ALL,
  outcome: FILTER_ALL,
  direction: FILTER_ALL,
  peer: null,
  due: FILTER_ALL,
};

/** 筛选只用到行上的这几个字段；待接入行没有负责人（`assigneeKind` 缺省）。 */
export interface IssueFilterRow {
  title: string;
  source: string;
  groupKey: IssueListGroupKey;
  assigneeKind?: AssigneeKind;
}

/** 行的额外可搜文字（来源名、负责人名等）。 */
export type IssueRowSearchText<R> = (row: R) => readonly string[];

function isSourceTagKey(value: string): value is SourceTagKey {
  return SOURCE_TAG_KEYS.some((key) => key === value);
}

/**
 * 来源键归到标签类别：内置来源查 `SOURCE_TAG_OF`；规格表里的外部平台按 `ui.tagGroup` 归类，
 * 归不进现有类别的算「外部平台」；两边都不认识的键（库里的旧值、UB 待办镜像的 `stabledge` 等）
 * 不归类，只能在「全部」里看到。
 */
export function sourceTagOf(source: string): SourceTagKey | null {
  if (Object.prototype.hasOwnProperty.call(SOURCE_TAG_OF, source)) {
    return SOURCE_TAG_OF[source as keyof typeof SOURCE_TAG_OF];
  }
  const spec = platformSpecOf(source);
  if (!spec?.external) return null;
  return isSourceTagKey(spec.ui.tagGroup) ? spec.ui.tagGroup : EXTERNAL_SOURCE_TAG;
}

/**
 * 行在负责人维度上的键：宿主的 `AssigneeKind` 原样透出，待接入行没有负责人时取「未指派」。
 * 同事负责（`colleague`）不在 `ASSIGNEE_FILTER_KEYS` 里，因此只在「全部」里出现。
 */
export type AssigneeRowKey = AssigneeKind | typeof UNASSIGNED_FILTER_KEY;

export function assigneeFilterKeyOf(row: IssueFilterRow): AssigneeRowKey {
  return row.assigneeKind ?? UNASSIGNED_FILTER_KEY;
}

/** 搜索框的字：去首尾空白、截到上限、转小写后按空白拆词。 */
export function queryTokens(query: string): string[] {
  return query
    .slice(0, ISSUE_FILTER_QUERY_MAX_CHARS)
    .trim()
    .toLocaleLowerCase()
    .split(ISSUE_FILTER_TOKEN_SPLIT)
    .filter(Boolean);
}

/** 有没有任何一项筛选在生效（用来显示「清空」和「没有匹配」）。 */
export function isFilterActive(filter: IssueFilterState): boolean {
  return (
    queryTokens(filter.query).length > 0 ||
    filter.source !== FILTER_ALL ||
    filter.group !== FILTER_ALL ||
    filter.assignee !== FILTER_ALL ||
    filter.outcome !== FILTER_ALL ||
    filter.direction !== FILTER_ALL ||
    filter.peer !== null ||
    filter.due !== FILTER_ALL
  );
}

function matchesQuery(haystack: readonly string[], tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const text = haystack.join("\n").toLocaleLowerCase();
  return tokens.every((token) => text.includes(token));
}

export function rowMatchesFilter<R extends IssueFilterRow>(
  row: R,
  filter: IssueFilterState,
  searchText?: IssueRowSearchText<R>,
): boolean {
  if (filter.source !== FILTER_ALL && sourceTagOf(row.source) !== filter.source) return false;
  if (filter.group !== FILTER_ALL && row.groupKey !== filter.group) return false;
  if (filter.assignee !== FILTER_ALL && assigneeFilterKeyOf(row) !== filter.assignee) return false;
  const tokens = queryTokens(filter.query);
  return matchesQuery([row.title, row.source, ...(searchText?.(row) ?? [])], tokens);
}

/** 过滤后的行，顺序不变；没有筛选时原样返回同一个数组。 */
export function filterIssueRows<R extends IssueFilterRow>(
  rows: readonly R[],
  filter: IssueFilterState,
  searchText?: IssueRowSearchText<R>,
): readonly R[] {
  if (!isFilterActive(filter)) return rows;
  return rows.filter((row) => rowMatchesFilter(row, filter, searchText));
}
