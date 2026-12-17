/**
 * 派给同事失败时的提示（Q266，用户已拍板）：界面一律「没能派给同事，任务仍在你名下，请点重试」，
 * 技术原因（错误码、UB 回的 message）只进日志。
 *
 * 例外（保留具体原因、不叫用户重试）：对方离职或停用（5628）、对方不在本企业或账号无效（5620）。
 * 这两类重试也派不出去，叫人「请点重试」只会让人一直点。
 *
 * `ISSUE_COLLEAGUE_IN_FLIGHT` 宿主有两种含义，按 `details.key` 区分：
 * - 带 share_uuid（`issues/colleague/assign.rs`、`reassign.rs`）：已经有一条没到终态的派任务，
 *   任务在同事那里，重试不会成功，提示先撤回；
 * - 不带（`commands/issue_colleague_dispatch.rs` 上一次派出没收尾、`_host.rs` 正在派）：稍后重试能成功。
 */
import { CommandError } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { ISSUE_ERROR } from "../../../platform/issueErrorCodes";
import { issueErrorDetail } from "../issueLogic";
import {
  DISPATCH_FAILED_I18N_KEY,
  DISPATCH_FAILED_LOG_MESSAGE,
  DISPATCH_LOG_ID_PLACEHOLDER,
} from "./constants";

/**
 * 重试也没用、要保留具体原因的码。码名从同事分享登记点取，用到时才读（登记点与待办模块成环）。
 */
function keptReasonKey(name: string): string | undefined {
  const code = TEAM_SHARE.codeName;
  if (name === code.PARTY_INACTIVE) return DISPATCH_FAILED_I18N_KEY.recipientInactive;
  if (name === code.RECIPIENT_UNAVAILABLE) return DISPATCH_FAILED_I18N_KEY.recipientUnavailable;
  return undefined;
}

/**
 * 日志里不留派发编号（`request_id`，同时是 UB 的幂等键）和 share / 用户 id 原文：
 * 32 位十六进制、标准 UUID、旧版 `req_` 前缀的编号都换成占位符。凭据类由 `logger` 的通用脱敏处理。
 */
const LOG_ID_RES: readonly RegExp[] = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b[0-9a-f]{32}\b/gi,
  /\breq_[A-Za-z0-9_-]+/g,
];

function errorCode(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}

/** 已经派给同事、派任务还在途（宿主在 `details.key` 带了那条 share_uuid；缺省或空串都算进行中）。 */
function alreadyAssigned(error: unknown): boolean {
  return (
    CommandError.is(error) &&
    error.code === ISSUE_ERROR.ISSUE_COLLEAGUE_IN_FLIGHT &&
    Boolean(error.details?.key)
  );
}

/**
 * 失败提示的 i18n key（pages 命名空间，不带插值）。具体原因（5628 / 5620 / 已派出）各入口一致；
 * 其余走 `fallback`：新建弹窗有「重试」按钮用 `retry`，列表行内没有按钮用 `reselect`（Q270）。
 */
export function dispatchErrorKey(
  error: unknown,
  fallback: string = DISPATCH_FAILED_I18N_KEY.retry,
): string {
  if (alreadyAssigned(error)) return DISPATCH_FAILED_I18N_KEY.alreadyAssigned;
  const name = TEAM_SHARE.normalizeCode(errorCode(error));
  return (name && keptReasonKey(name)) || fallback;
}

/**
 * 换人才派得出去（Q276）：对方离职 / 停用、不在本企业。这时给「转给其他同事」，不给「重试」；
 * 其余（可重试的）只给「重试」。
 */
export function needsOtherColleague(error: unknown): boolean {
  if (alreadyAssigned(error)) return false;
  const name = TEAM_SHARE.normalizeCode(errorCode(error));
  return Boolean(name && keptReasonKey(name));
}

/** 去掉派发编号等 id 原文后的错误原因，只给日志用。 */
export function scrubDispatchDetail(detail: string): string {
  return LOG_ID_RES.reduce((text, re) => text.replace(re, DISPATCH_LOG_ID_PLACEHOLDER), detail);
}

/** 把派出失败的技术原因记进日志（宿主 host.log 的 `[frontend]` 行）。 */
export function logDispatchFailure(error: unknown): void {
  logger.warn(DISPATCH_FAILED_LOG_MESSAGE, {
    code: errorCode(error),
    retryable: CommandError.is(error) ? error.retryable : null,
    detail: scrubDispatchDetail(issueErrorDetail(error)),
  });
}
