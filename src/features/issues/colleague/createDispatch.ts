/**
 * 新建任务时选了同事（Q175-D6 / F13②）：先按「自己」建任务，建成后再经 `issue_reassign(kind=colleague)`
 * 派给同事。派出失败时任务留在自己名下，把失败交回界面提示（技术原因只进日志），不吞掉。
 *
 * 链接只外发 `url` 种类的 https 链接（本地对话、文件路径等不发，宿主同样只取 url 种类）；超过上限或
 * 不合法时在建任务之前就拦下，不截断。
 */
import type { IssueCreateInput, IssueLink } from "../../../generated/commands";
import { toDueWire } from "../assignee/dueWire";
import type { ColleaguePick } from "../assigneeValue";
import { TASK_LINK_ERROR, type TaskLinkError } from "../links/constants";
import { validateTaskLinks } from "../links/taskLinks";
import { useIssuesStore } from "../issuesStore";
import { logDispatchFailure } from "./dispatchError";
import { isOutboundUrlLink } from "./kindGuards";
import { colleagueReassignInput } from "./reassignInput";

/** 会随派任务发给同事的链接（url 种类、https、未删除）。 */
export function outboundLinks(links: readonly IssueLink[]): IssueLink[] {
  return links.filter((link) => !link.deleted && isOutboundUrlLink(link));
}

/**
 * 派出前的链接预校验：没问题返回 null；超过条数上限返回 `too_many`，其余取第一条问题。
 * 摘要在本机任务里没有，按空串校验。
 */
export function outboundLinksError(links: readonly IssueLink[]): TaskLinkError | null {
  const errors = validateTaskLinks(
    outboundLinks(links).map((link) => ({ url: link.value, summary: "" })),
  );
  if (errors.includes(TASK_LINK_ERROR.tooMany)) return TASK_LINK_ERROR.tooMany;
  return errors.find((error) => error !== null) ?? null;
}

export interface CreateDispatchResult {
  id: string;
  /** 派给同事失败的原因；没选同事或派出成功时为 null。 */
  dispatchError: unknown;
}

/**
 * 把已建好的任务派给同事。成功返回 null，失败记日志并返回错误；新建后的首次派出与「重试」共用。
 */
export async function dispatchToColleague(
  issueId: string,
  colleague: ColleaguePick,
  dueAt: number | null,
): Promise<unknown> {
  try {
    await useIssuesStore.getState().reassign(
      issueId,
      colleagueReassignInput({
        userUuid: colleague.userUuid,
        display: colleague.display,
        dueWire: toDueWire(dueAt),
        note: null,
      }),
    );
    return null;
  } catch (error) {
    logDispatchFailure(error);
    return error;
  }
}

/**
 * 建任务（负责人一律按 `input` 走，选同事时调用方已把它设成 self），再按需派给同事。
 * 建任务本身失败直接抛出，与原流程一致。
 */
export async function createThenDispatch(
  input: IssueCreateInput,
  colleague: ColleaguePick | null,
): Promise<CreateDispatchResult> {
  const record = await useIssuesStore.getState().create(input);
  if (!colleague) return { id: record.id, dispatchError: null };
  return {
    id: record.id,
    dispatchError: await dispatchToColleague(record.id, colleague, input.dueAt),
  };
}
