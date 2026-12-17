import {
  isKnownUbOrchestrationErrorCode,
  UB_ORCHESTRATION_ERROR_CATALOG,
} from "./budgetRequestErrors";
import type { DabErrorDetail } from "./dabError";
import { DAB_ERROR_CATALOG } from "./dabErrorCatalog";
import { DAB_ERROR_CODE, isKnownDabErrorCode } from "./dabErrorCodes";
import type { DabErrorDefinition } from "./errorPolicyTypes";
import { isKnownLocalErrorCode } from "./localErrorCodes";
import { LOCAL_ERROR_CATALOG } from "./localErrorPolicy";

export { DAB_ERROR_CATALOG } from "./dabErrorCatalog";
export type { DabErrorAction, DabErrorDefinition, DabRetryMode } from "./errorPolicyTypes";

/** 认不出的码：fail-closed，暂停排队，交给用户判断。 */
const UNKNOWN_DEFINITION: DabErrorDefinition = {
  textKey: "errors.codes.unknown",
  retryMode: "none",
  actions: ["dismiss"],
  pausesQueue: true,
};

export interface DabErrorDecision extends DabErrorDefinition {
  code: string;
  known: boolean;
  canRetry: boolean;
}

function lookupDefinition(code: string): DabErrorDefinition | null {
  if (isKnownDabErrorCode(code)) return DAB_ERROR_CATALOG[code];
  if (isKnownLocalErrorCode(code)) return LOCAL_ERROR_CATALOG[code];
  if (isKnownUbOrchestrationErrorCode(code)) return UB_ORCHESTRATION_ERROR_CATALOG[code];
  return null;
}

/** 查找顺序：DAB 目录 → 前端本地 / 宿主目录 → UB orchestration 透传码 → unknown。 */
export function decideDabError(
  detail: Pick<DabErrorDetail, "code" | "retryable">,
): DabErrorDecision {
  const matched = lookupDefinition(detail.code);
  const known = matched !== null;
  const definition = matched ?? UNKNOWN_DEFINITION;
  const serverRetryable =
    detail.retryable === true &&
    (definition.retryMode === "bounded" || definition.retryMode === "backoff");
  const canRetry =
    (serverRetryable || definition.manualRetry === true) && definition.actions.includes("retry");
  return { code: detail.code, known, ...definition, canRetry };
}

/** 刷新用户 token 无法修复的 401 分类：上游凭据、企业域授权、会话已失效。 */
const REFRESH_WILL_NOT_HELP: readonly string[] = [
  DAB_ERROR_CODE.PROVIDER_AUTH_FAILED,
  DAB_ERROR_CODE.COMPANY_SCOPE_AUTH_REQUIRED,
  DAB_ERROR_CODE.COMPANY_SCOPE_AUTH_FAILED,
  DAB_ERROR_CODE.COMPANY_SCOPE_FORBIDDEN,
  DAB_ERROR_CODE.DESKTOP_TOKEN_INVALID,
  DAB_ERROR_CODE.DESKTOP_SESSION_REVOKED,
];

/**
 * REST 路径的 401 是否值得刷新一次用户 token。
 *
 * 这里**故意 fail-open**：缺少 detail 或 code 不认识时返回 `true`，因为 REST
 * 请求重放是幂等安全的，多刷一次的代价只是一次网络往返。需要 fail-closed 的
 * 流式自动重试判定请用 [`isDesktopCredentialStale`]。
 */
export function shouldRefreshUserToken(httpStatus: number, detail: DabErrorDetail | null): boolean {
  if (httpStatus !== 401) return false;
  if (!detail) return true;
  if (detail.upstreamHttpStatus === 401) return false;
  return !REFRESH_WILL_NOT_HELP.includes(detail.code);
}

/**
 * 是否为"桌面端自己的 JWT 到期"——即换一份凭据租约就能恢复的那一类失败。
 *
 * 与 [`shouldRefreshUserToken`] 相反，本判定**必须 fail-closed**：它是流式
 * 请求自动重试的唯一闸门，而流式重放会重复计费、重复执行工具、并可能产出重复
 * 内容。因此只认 DAB 明确下发的 `DESKTOP_TOKEN_EXPIRED`；缺 code、未知 code、
 * 裸 401 一律返回 `false`，交由用户显式重试。
 */
export function isDesktopCredentialStale(detail: DabErrorDetail | null): boolean {
  if (!detail) return false;
  if (detail.upstreamHttpStatus === 401) return false;
  return detail.code === DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED;
}
