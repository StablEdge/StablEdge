/**
 * userbackend `op` 分发接入层（`POST {baseUrl}/users`）。
 *
 * 契约见 `docs/跨仓协作/企业端登录联调.md`：所有用户域操作打同一个路径，靠请求体
 * 的 `op` 字段分发，响应统一包络 `{code, message, data}`。注意这与 DAB 的 FastAPI
 * `{detail}` 是两种壳，所以本文件不复用 `httpError.ts` 的取文案逻辑。
 *
 * 为什么这里自己持有 fetch（网络边界白名单已同步登记 eslint `API_HTTP_FILES` 与
 * check-structure `tauri-plugin-http-api-only`）：op 分发必须**同时**读业务码和
 * HTTP 状态码——实名未过是 `4506` + HTTP 403、refresh 重放是 `4220` + HTTP 401，
 * 而 `apiClient.requestWithRetry` 在 `!resp.ok` 时直接把响应体榨成一句话抛掉，
 * 拿不到需要分流的业务码；它的 401 自动重试也会把"密码错误"误当成 token 过期。
 *
 * Q-104 起 `login` / `change_password` / `logout` 改由宿主转发（`deviceTrustRelay.ts`）：宿主代带
 * 受信设备凭证、收下新凭证并从响应里剔除；其余 op 仍直连。两条路交回同形的原始结果，
 * 解包、改密上报与日志都在 `callOp` 里统一做。包络解包与结果解析拆在 `userBackendParse.ts`。
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type { JsonValue } from "../../generated/commands";
import { logger } from "../../platform/log";
import {
  isDeviceTrustOp,
  relayDeviceTrustOp,
  type UserBackendOpResponse,
} from "./deviceTrustRelay";
import { RETRY_AFTER_HEADER, USER_BACKEND_CODE } from "./constants";
import { reportIfPasswordChanged } from "./passwordChanged";
import { reportIfPasswordChangeRequired } from "./passwordChangeRequired";
import { UserBackendError } from "./userBackendError";
import {
  asRecord,
  num,
  parseChangePasswordResponse,
  str,
  type ChangePasswordResponse,
} from "./userBackendFields";
import {
  parseCompanies,
  parseLoginResult,
  parseRefreshResult,
  parseSwitchCompanyResult,
  unwrapEnvelope,
  type CompanyContext,
  type LoginResult,
  type RefreshResult,
  type RefreshTtlDays,
  type SwitchCompanyResult,
} from "./userBackendParse";

// 业务码、错误类型与解析函数分别拆在 `constants.ts` / `userBackendError.ts` / `userBackendParse.ts`，
// 这里重导出保持原入口。
export { USER_BACKEND_CODE, UserBackendError, parseChangePasswordResponse };
export type { ChangePasswordResponse };
export {
  parseCompany,
  parseLoginResult,
  parseRefreshResult,
  parseSwitchCompanyResult,
  unwrapEnvelope,
} from "./userBackendParse";
export type {
  CompanyContext,
  LoginResult,
  RefreshResult,
  RefreshTtlDays,
  SwitchCompanyResult,
} from "./userBackendParse";

// ── 传输 ────────────────────────────────────────────────────────

export interface OpContext {
  /** 形如 `{origin}/api/v1`，与 `authManager.baseUrl` 同源。 */
  baseUrl: string;
  /** 需要鉴权的 op 传 user-first access token；`login` / `refresh` 不传。 */
  token?: string | null;
  deviceId?: string | null;
  /** 当前账号（Q-104 改密 / 登出时宿主据此定位受信设备凭证）；缺省时宿主取已安装会话的账号。 */
  userUuid?: string | null;
}

type OpPayload = Record<string, JsonValue>;

/** 直连 UB（`login` / `change_password` / `logout` 以外的 op）。 */
async function fetchOp(
  op: string,
  payload: OpPayload,
  ctx: OpContext,
): Promise<UserBackendOpResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Client-Platform": "stabledge-desktop",
  };
  if (ctx.token) headers["Authorization"] = `Bearer ${ctx.token}`;
  if (ctx.deviceId) headers["X-Device-Id"] = ctx.deviceId;

  let resp: Response;
  try {
    resp = await tauriFetch(`${ctx.baseUrl}/users`, {
      method: "POST",
      headers,
      body: JSON.stringify({ op, ...payload }),
    });
  } catch (e) {
    // 网络层失败与业务失败必须可区分：`code` 用 0 表示"没走到服务端"，
    // 上层据此走退避重试而不是把用户踢回登录页。
    throw new UserBackendError(0, 0, String((e as Error)?.message ?? e));
  }
  const body: unknown = await resp.json().catch(() => null);
  return {
    status: resp.status,
    body,
    retryAfter: resp.headers.get(RETRY_AFTER_HEADER),
    requestId: resp.headers.get("x-request-id") ?? "",
  };
}

async function callOp<T>(op: string, payload: OpPayload, ctx: OpContext): Promise<T> {
  if (!ctx.baseUrl) throw new UserBackendError(-1, 0, "backend route unavailable");

  const resp = isDeviceTrustOp(op)
    ? await relayDeviceTrustOp(op, payload, ctx)
    : await fetchOp(op, payload, ctx);
  const envelope = asRecord(resp.body);
  logger.info("[api:dev] userbackend operation completed", {
    op,
    httpStatus: resp.status,
    businessCode: envelope ? num(envelope, "code") : null,
    requestId: resp.requestId,
  });
  // 已登录时走单飞登出 / 强制改密页（是否已登录由处理方判断）；错误照常抛给调用方。
  reportIfPasswordChanged(resp.status, resp.body);
  reportIfPasswordChangeRequired(resp.status, resp.body);
  return unwrapEnvelope<T>(resp.status, resp.body, resp.retryAfter);
}

export interface LoginParams {
  username: string;
  password: string;
  refreshTtlDays: RefreshTtlDays;
  deviceId?: string;
  deviceName?: string;
}

/**
 * 登录。自 0.4.0 起不再发送 `client_type: "desktop"`，因此不会主动触发
 * userbackend 的桌面实名门禁。`4506` 仍保留兼容映射，便于识别尚未更新的服务端。
 * 经宿主转发：宿主代带 / 换存受信设备凭证（Q-104），返回的 data 里没有凭证字段。
 */
export async function opLogin(params: LoginParams, ctx: OpContext): Promise<LoginResult> {
  const data = await callOp<unknown>(
    "login",
    {
      username: params.username,
      password: params.password,
      refresh_ttl_days: params.refreshTtlDays,
      ...(params.deviceId ? { device_id: params.deviceId } : {}),
      ...(params.deviceName ? { device_name: params.deviceName } : {}),
    },
    { ...ctx, token: null },
  );
  return parseLoginResult(data);
}

/**
 * 用旧密码改密（Q-91 强制改密页只用这一种；短信改密不做）。接受 user-first token，不需要企业上下文。
 */
export async function opChangePassword(
  params: { oldPassword: string; newPassword: string },
  ctx: OpContext,
): Promise<ChangePasswordResponse> {
  const data = await callOp<unknown>(
    "change_password",
    { old_password: params.oldPassword, password: params.newPassword },
    ctx,
  );
  return parseChangePasswordResponse(data);
}

/**
 * 登录前能力（UB 0.4.7 B.5）：免登录、不带 token、不走受信转发。老 UB 不认这个 op，回 4203（抛
 * `UserBackendError`）。`login_identifiers` 缺失或不是字符串数组时返回 `null`，由调用方保持旧文案。
 */
export async function opAuthOptions(ctx: OpContext): Promise<string[] | null> {
  const data = await callOp<unknown>("auth_options", {}, { ...ctx, token: null });
  const ids = asRecord(data)?.login_identifiers;
  return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? ids : null;
}

/**
 * 本人资料（Q-315 只取真名）。用 user-first access token；`user.real_name` 缺失时为空串。
 */
export async function opMe(ctx: OpContext): Promise<{ realName: string }> {
  const data = await callOp<unknown>("me", {}, ctx);
  return { realName: str(asRecord(asRecord(data)?.user) ?? {}, "real_name") };
}

/** 列企业。需要已实名的 user-first access token。 */
export async function opCompanies(ctx: OpContext): Promise<CompanyContext[]> {
  const data = await callOp<unknown>("companies", {}, ctx);
  const record = asRecord(data);
  return parseCompanies(record?.items ?? data);
}

/**
 * 切换企业，换取 enterprise access token。
 *
 * 必须用 user-first token 调；拿企业 token 再来切会被服务端回 401
 * `user-first token required`。
 */
export async function opSwitchCompany(
  params: { companyUserUuid: string; companyUuid?: string },
  ctx: OpContext,
): Promise<SwitchCompanyResult> {
  const data = await callOp<unknown>(
    "switch_company",
    {
      company_user_uuid: params.companyUserUuid,
      ...(params.companyUuid ? { company_uuid: params.companyUuid } : {}),
    },
    ctx,
  );
  return parseSwitchCompanyResult(data);
}

/**
 * 用 refresh token 换新的 user-first access。
 *
 * 不要求 access token，也不返回 `user` / `companies` / `auth_status`。成功后旧
 * refresh 立即失效，调用方必须换存新的，否则下次刷新会撞 `4220`（重放）。
 */
export async function opRefresh(refreshToken: string, ctx: OpContext): Promise<RefreshResult> {
  const data = await callOp<unknown>(
    "refresh",
    { refresh_token: refreshToken },
    { ...ctx, token: null },
  );
  return parseRefreshResult(data);
}

/**
 * 注销。带 `refresh_token` 只撤销该设备的 session family；只带 access token 会
 * 撤销该用户的全部 refresh session，此时宿主同时删掉本机该账号的受信设备凭证（Q-104）。
 */
export async function opLogout(
  params: { refreshToken?: string | null },
  ctx: OpContext,
): Promise<void> {
  await callOp<unknown>(
    "logout",
    params.refreshToken ? { refresh_token: params.refreshToken } : {},
    ctx,
  );
}
