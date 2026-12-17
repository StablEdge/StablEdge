/**
 * userbackend `op` 响应的包络解包与结果解析（纯函数，供单测直接调用）。
 *
 * 从 `userBackend.ts` 拆出控制体积（Q-104 起那边多了宿主转发分支）；`userBackend.ts`
 * 原样重导出本文件全部导出，调用方入口不变。字段读取见 `userBackendFields.ts`。
 */
import {
  parseOwnershipDepartment,
  type OwnershipDepartment,
} from "../../entities/quota/desktopEntitlement";
import { USER_BACKEND_CODE, USER_BACKEND_FIELD } from "./constants";
import { bodyErrorTag } from "./passwordChanged";
import { UserBackendError } from "./userBackendError";
import {
  asRecord,
  bodyErrorDetails,
  boolOrNull,
  errorMessageFrom,
  num,
  str,
} from "./userBackendFields";

/** refresh 会话时长，服务端只接受这两个值（非法值回 `4218`）。 */
export type RefreshTtlDays = 7 | 30;

/** 单个企业上下文（登录 / 列企业 / 切换企业三处同形）。 */
export interface CompanyContext {
  companyUuid: string;
  companyUserUuid: string;
  companyName: string;
  shortName: string;
  logoUrl: string;
  /** 成员状态；服务端未下发时为 `null`（不假设 active）。 */
  status: number | null;
  /** 企业状态；服务端未下发时为 `null`。 */
  companyStatus: number | null;
  /** 切企响应用于首屏；实时权威值以 DAB `/entitlement` 为准。 */
  ownershipDepartment: OwnershipDepartment | null;
  /** 本人在这家企业的昵称（Q-315）；旧 UB 不下发或为空时不带。 */
  nickname?: string;
}

export interface LoginResult {
  /** user-first access token；只能用来读本人资料、列企业、切企业。 */
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: string;
  refreshExpiresIn: number;
  refreshTtlDays: number | null;
  companies: CompanyContext[];
  userUuid: string;
  username: string;
  /** `user.real_name`（Q-315 显示名的第一位）；解析结果总会带上，没有时为空串。 */
  realName?: string;
  /** 实名资料状态；字段缺失时为 `null`（未知，不拦）。0.4.0 起不再作为桌面登录前置条件。 */
  realPersonVerified: boolean | null;
  /** 强制改密标志（Q-91，库内标志 AND 服务端开关）；为真时只能先改密。 */
  mustChangePassword: boolean;
}

export interface SwitchCompanyResult {
  /** enterprise access token；调 DAB 企业能力只认这个。 */
  accessToken: string;
  expiresIn: number;
  company: CompanyContext;
}

export interface RefreshResult {
  accessToken: string;
  expiresIn: number;
  /** 旧 refresh 立即失效，必须换存这个新的。 */
  refreshToken: string;
  /** 登录时定下的固定截止时间，refresh 不会往后推。 */
  refreshExpiresAt: string;
  /** 响应里的强制改密标志（Q-91）；旧服务端不下发时为 `null`。 */
  mustChangePassword: boolean | null;
}

/**
 * 解包 `{code, message, data}`，失败一律抛 `UserBackendError`。
 *
 * 包络缺失时（网关 HTML 错误页、FastAPI 422 等）用 HTTP 状态码合成一个业务码，
 * 这样上层只需处理一种错误类型；`code` 取负的状态码，不会与真实业务码撞号。
 */
export function unwrapEnvelope<T>(
  httpStatus: number,
  body: unknown,
  retryAfterHeader: string | null = null,
): T {
  const record = asRecord(body);
  const code = record ? num(record, "code") : null;
  // `data.details` 与 `Retry-After` 头一起保留：4222 / 4610 / 4611 要用它们算剩余时长。
  const fail = (businessCode: number) => {
    const extras = { details: bodyErrorDetails(body), retryAfterHeader };
    const message = errorMessageFrom(body, httpStatus);
    return new UserBackendError(businessCode, httpStatus, message, bodyErrorTag(body), extras);
  };

  if (code === null) {
    if (httpStatus >= 200 && httpStatus < 300 && record) {
      // 没有 code 字段但 HTTP 成功：按裸 data 处理，容忍服务端未上包络的端点。
      return (record.data ?? record) as T;
    }
    throw fail(-httpStatus);
  }

  if (code !== USER_BACKEND_CODE.OK) throw fail(code);

  return (record as Record<string, unknown>).data as T;
}

/** 解析单个企业上下文；缺少两个 UUID 之一即判无效（切企业必须靠它们定位）。 */
export function parseCompany(value: unknown): CompanyContext | null {
  const record = asRecord(value);
  if (!record) return null;
  const companyUuid = str(record, "company_uuid");
  const companyUserUuid = str(record, "company_user_uuid");
  if (!companyUuid || !companyUserUuid) return null;
  const nickname = str(record, "nickname") || str(asRecord(record.member) ?? {}, "nickname");
  return {
    companyUuid,
    companyUserUuid,
    companyName: str(record, "company_name"),
    shortName: str(record, "short_name"),
    logoUrl: str(record, "logo_url"),
    status: num(record, "status"),
    companyStatus: num(record, "company_status"),
    ownershipDepartment: parseOwnershipDepartment(record.ownership_department),
    ...(nickname ? { nickname } : {}),
  };
}

export function parseCompanies(value: unknown): CompanyContext[] {
  if (!Array.isArray(value)) return [];
  return value.map(parseCompany).filter((company): company is CompanyContext => company !== null);
}

export function parseLoginResult(data: unknown): LoginResult {
  const record = asRecord(data);
  const accessToken = record ? str(record, "access_token") : "";
  const refreshToken = record ? str(record, "refresh_token") : "";
  if (!record || !accessToken || !refreshToken) {
    throw new UserBackendError(-1, 200, "login response missing access_token or refresh_token");
  }
  const user = asRecord(record.user) ?? {};
  const authStatus = asRecord(record.auth_status) ?? {};
  return {
    accessToken,
    expiresIn: num(record, "expires_in") ?? 0,
    refreshToken,
    refreshExpiresAt: str(record, "refresh_expires_at"),
    refreshExpiresIn: num(record, "refresh_expires_in") ?? 0,
    refreshTtlDays: num(record, "refresh_ttl_days"),
    companies: parseCompanies(record.companies),
    userUuid: str(user, "uuid"),
    username: str(user, "username"),
    realName: str(user, "real_name"),
    realPersonVerified: boolOrNull(authStatus, "real_person_verified"),
    mustChangePassword: record[USER_BACKEND_FIELD.MUST_CHANGE_PASSWORD] === true,
  };
}

export function parseSwitchCompanyResult(data: unknown): SwitchCompanyResult {
  const record = asRecord(data);
  const accessToken = record ? str(record, "access_token") : "";
  const company = record ? parseCompany(record.company) : null;
  if (!record || !accessToken || !company) {
    throw new UserBackendError(-1, 200, "switch-company response missing access_token or company");
  }
  return { accessToken, expiresIn: num(record, "expires_in") ?? 0, company };
}

export function parseRefreshResult(data: unknown): RefreshResult {
  const record = asRecord(data);
  const accessToken = record ? str(record, "access_token") : "";
  const refreshToken = record ? str(record, "refresh_token") : "";
  if (!record || !accessToken || !refreshToken) {
    throw new UserBackendError(-1, 200, "refresh response missing access_token or refresh_token");
  }
  return {
    accessToken,
    expiresIn: num(record, "expires_in") ?? 0,
    refreshToken,
    refreshExpiresAt: str(record, "refresh_expires_at"),
    mustChangePassword: boolOrNull(record, USER_BACKEND_FIELD.MUST_CHANGE_PASSWORD),
  };
}
