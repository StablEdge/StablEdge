/**
 * Q175-D6 临时守卫：宿主已给 `AssigneeKind` 加 `colleague`、`LinkKind` 加 `url`、`IssueRecord` 加
 * `colleague`，但本分支不重新生成 `src/generated`。这里用扩展类型兜住；主会话跑 codegen 后可把
 * `*Ext` 换回 generated 类型、删掉本文件。
 */
import type { AssigneeKind, IssueLink, IssueRecord, LinkKind } from "../../../generated/commands";
import {
  COLLEAGUE_ASSIGNEE_KIND,
  COLLEAGUE_ROLE,
  PICKED_ASSIGNEE_KIND,
  URL_LINK_KIND,
  URL_LINK_SCHEME,
} from "./constants";

export type AssigneeKindExt = AssigneeKind | typeof COLLEAGUE_ASSIGNEE_KIND;
export type LinkKindExt = LinkKind | typeof URL_LINK_KIND;

/** 任务行上带出的远端派任务信息（宿主 `IssueColleagueInfo`，camelCase）。 */
export interface IssueColleagueInfoLocal {
  shareUuid: string;
  requestId: string;
  role: string;
  assigneeUserUuid: string;
  assigneeDisplay: string;
  status: string;
  statusAt: number;
  reason: string | null;
  reasonCode: string | null;
  suggestUserUuid: string | null;
  submittedSummary: string | null;
  /** 接收方本机点「开始做」的时间（毫秒，Q272③a）；旧宿主没有这个字段。 */
  startedAt?: number | null;
}

export function assigneeKindOf(issue: Pick<IssueRecord, "assigneeKind">): AssigneeKindExt {
  return issue.assigneeKind;
}

export function isColleagueAssignee(issue: Pick<IssueRecord, "assigneeKind">): boolean {
  return assigneeKindOf(issue) === COLLEAGUE_ASSIGNEE_KIND;
}

/** 负责人是我自己（列表「完成」按钮、详情隐藏「授权」共用这一个判断）。 */
export function isSelfAssignee(issue: Pick<IssueRecord, "assigneeKind">): boolean {
  return assigneeKindOf(issue) === PICKED_ASSIGNEE_KIND.self;
}

/** 宿主新字段 `colleague`；generated 还没有时按可选读取。 */
export function colleagueInfoOf(issue: IssueRecord): IssueColleagueInfoLocal | null {
  const extended: IssueRecord & { colleague?: IssueColleagueInfoLocal | null } = issue;
  return extended.colleague ?? null;
}

/** 这条任务是同事派给我的（本机角色 assignee，Q175-D9）。 */
export function isAssignedToMe(issue: IssueRecord): boolean {
  return colleagueInfoOf(issue)?.role === COLLEAGUE_ROLE.assignee;
}

/** 会随派任务外发的链接：`url` 种类、https。 */
export function isOutboundUrlLink(link: Pick<IssueLink, "kind" | "value">): boolean {
  // 宽化到扩展类型（generated 的 LinkKind 还没有 "url"），不是收窄。
  const kind = link.kind as LinkKindExt;
  return kind === URL_LINK_KIND && link.value.startsWith(URL_LINK_SCHEME);
}
