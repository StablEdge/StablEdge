/**
 * 关键词搜索时，标题之外还要能搜到的文字：来源名（翻译后的，来源类别和标签上写的都算）、发起人、负责人名
 *（同事负责时是同事的名字与「同事」）；同事派来待接受的任务能按派发人的名字搜到。
 * 按对方搜索（待办历史 F5）：任务行上还要能搜到对方——同事派任务不管现在谁负责都算（映射里
 * 派出方存的是接收人、接收方存的是派发人，被拒绝后改回自己也还在），从待接入转来的是发起人。
 * 纯函数，翻译函数、对话名与发起人名由调用方给，便于单测。
 */
import { colleagueInfoOf, isColleagueAssignee } from "../colleague/kindGuards";
import { ISSUE_LIST_I18N_PREFIX, SELF_ASSIGNEE } from "./constants";
import type { IssueListRow } from "./groupRows";
import { sourceTagOf } from "./issueFilter";
import { sourceLabelKey } from "./sourceLabel";

export type RowSearchTranslate = (key: string) => string;

/** 对话 id → 对话名；找不到返回 undefined。 */
export type ThreadTitleOf = (threadId: string) => string | undefined;

/** 任务 id → 发起人显示名（接入记录里的）；没有返回 undefined。 */
export type ActorNameOf = (issueId: string) => string | undefined;

const NO_ACTOR_NAME: ActorNameOf = () => undefined;

export function rowSearchText(
  row: IssueListRow,
  t: RowSearchTranslate,
  threadTitle: ThreadTitleOf,
  actorName: ActorNameOf = NO_ACTOR_NAME,
): string[] {
  const texts: string[] = [];
  const tag = sourceTagOf(row.source);
  // 来源类别（「同事」）和标签上实际写的（「派来」「请求」等）都能搜到。
  if (tag) texts.push(t(`${ISSUE_LIST_I18N_PREFIX}.source.${tag}`), t(sourceLabelKey(row, tag)));
  if (row.kind === "intake") {
    const { item } = row;
    texts.push(item.actorDisplay ?? "", item.text);
    if (item.agent) texts.push(threadTitle(item.agent.originThreadId) ?? "");
    return texts.filter(Boolean);
  }
  if (row.kind === "offer") {
    texts.push(row.offer.assignerName);
    return texts.filter(Boolean);
  }
  if (row.kind === "question") {
    const { question, master_title: master, source_thread_title: source } = row.item;
    texts.push(question.title, question.body, master ?? "", source ?? "");
    return texts.filter(Boolean);
  }
  const { issue } = row;
  texts.push(colleagueInfoOf(issue)?.assigneeDisplay ?? "", actorName(issue.id) ?? "");
  if (issue.assigneeKind === SELF_ASSIGNEE) {
    texts.push(t(`${ISSUE_LIST_I18N_PREFIX}.filter.assignee.self`));
  } else if (isColleagueAssignee(issue)) {
    texts.push(t(`${ISSUE_LIST_I18N_PREFIX}.assignee.colleague`));
  } else {
    texts.push(t(`${ISSUE_LIST_I18N_PREFIX}.filter.assignee.agent`));
    if (issue.assigneeThreadId) texts.push(threadTitle(issue.assigneeThreadId) ?? "");
  }
  return texts.filter(Boolean);
}
