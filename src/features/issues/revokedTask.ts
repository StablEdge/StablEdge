/**
 * 被撤回的派任务（Q242 ②）：宿主拉回 `source_type=task` 且 `source_status=revoked` 的待办时，
 * 不存服务端标题与正文，标题写成占位（宿主 `stabledge_constants::REVOKED_TITLE_PLACEHOLDER`）。
 * 前端见到占位标题显示本地化的「已撤回的任务」，内容区显示空态。
 *
 * 详情以宿主下发的 `todo.revoked` 为准（[`isRevokedIssue`]）；列表行拿不到 `todo` 时才用占位标题兜底。
 */
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "./constants";

/** 与宿主 `REVOKED_TITLE_PLACEHOLDER` 保持一致。 */
export const REVOKED_TITLE_PLACEHOLDER = "stabledge:revoked_task";
export const REVOKED_TITLE_KEY = "issues.revoked.title";
export const REVOKED_EMPTY_KEY = "issues.revoked.empty";

export function isRevokedTitle(title: string): boolean {
  return title === REVOKED_TITLE_PLACEHOLDER;
}

/** 是否被撤回：有宿主下发的 `todo` 时看 `todo.revoked`，没有（列表行、旧宿主）时看占位标题。 */
export function isRevokedIssue(title: string, todo: { revoked: boolean } | null): boolean {
  return todo ? todo.revoked : isRevokedTitle(title);
}

/** 展示用标题（纯函数）：占位换成本地化文案，其余原样。 */
export function displayIssueTitle(title: string, t: (key: string) => string): string {
  return isRevokedTitle(title) ? t(REVOKED_TITLE_KEY) : title;
}

/** 组件里用的写法。 */
export function useIssueTitle(title: string): string {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return displayIssueTitle(title, t);
}
