/**
 * 新建任务的预填草稿：对话里选中文字、系统提醒栏「转成任务」都先生成草稿，
 * 再经 `issueDraftRequestStore` 切到任务页打开新建对话框，由本人确认后才建。
 */
import type { IssueLink, IssueSource } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import { ISSUE_DRAFT_TITLE_CHARS, ISSUE_REMINDER_LINK_PREFIX } from "./constants";

export interface IssueDraft {
  title: string;
  description: string;
  source: IssueSource;
  links: IssueLink[];
}

/** 草稿要的提醒字段（与 `SystemReminder` 同名字段一致，免得任务域依赖提醒栏）。 */
export interface IssueDraftReminder {
  id: string;
  title: string;
  message?: string;
}

/** 取第一行非空文字的前若干字做标题。 */
export function draftTitle(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  return Array.from(firstLine).slice(0, ISSUE_DRAFT_TITLE_CHARS).join("");
}

/** 选中文字建任务：文字整段进描述，选区所在对话记成关联。 */
export function draftFromSelection(text: string, threadId: string | null): IssueDraft {
  const links: IssueLink[] = threadId ? [{ kind: "thread", value: threadId, deleted: false }] : [];
  return { title: draftTitle(text), description: text.trim(), source: "selection", links };
}

export function reminderLinkValue(reminderId: string): string {
  return `${ISSUE_REMINDER_LINK_PREFIX}${reminderId}`;
}

/** 系统提醒转任务：标题、正文预填，提醒 id 记成关联（宿主据此防重复转换）。 */
export function draftFromReminder(reminder: IssueDraftReminder): IssueDraft {
  return {
    title: Array.from(reminder.title.trim()).slice(0, ISSUE_DRAFT_TITLE_CHARS).join(""),
    description: reminder.message?.trim() ?? "",
    source: "system_reminder",
    links: [{ kind: "reminder", value: reminderLinkValue(reminder.id), deleted: false }],
  };
}

/** 宿主报「这条提醒已经转过」时给出的已有任务 id；其他错误返回 null。 */
export function alreadyConvertedIssueId(error: unknown): string | null {
  if (!CommandError.is(error) || error.code !== ISSUE_ERROR.ISSUE_ALREADY_CONVERTED) return null;
  return error.details?.key ?? null;
}
