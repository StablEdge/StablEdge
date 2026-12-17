/**
 * `@` 同事候选：请求 UB `/colleagues` 并把响应收敛成统一结构。
 *
 * - 个人账号没有企业 token：用户本来就没有同事可选，不发请求、不算失败（菜单不弹）；
 * - 有企业 token 但请求失败：返回 `failed`，由菜单显示「加载失败」，并打一条只含状态码的 warn；
 * - `getEnterprise` 直接返回 `resp.json()`，不拆 UB 信封：首选形状是
 *   `{ code, message, data: { items, truncated } }`，兼容顶层 `{ items }`、`{ data: [] }` 与裸数组，
 *   其余形状当空列表；信封 `code` 存在且不是成功码时按加载失败处理。
 */
import { apiClient } from "../../api/client";
import { authManager } from "../../api/auth";
import { USER_BACKEND_CODE } from "../../api/auth/userBackend";
import { logger } from "../../platform/log";
import { fromWireNames, personDisplayName, personSearchNames } from "../../entities/person";
import { COLLEAGUES_LIMIT, COLLEAGUES_PATH } from "./constants";

export interface ColleagueBrief {
  user_uuid: string;
  company_user_uuid: string;
  username: string;
  real_name: string;
  nickname?: string;
  avatar_url?: string;
  department_name?: string;
}

export interface ColleagueList {
  items: ColleagueBrief[];
  truncated: boolean;
}

export type ColleagueFetchResult =
  | ({ status: "ok" } & ColleagueList)
  | { status: "unavailable" }
  | { status: "failed" };

/** 显示名：真名 > 昵称 > 用户名（规则见 `entities/person`）。 */
export function colleagueDisplayName(c: ColleagueBrief): string {
  return personDisplayName(fromWireNames(c));
}

/** 本地过滤用的名字：真名、昵称、用户名（Q-315 三名混合检索）。 */
export function colleagueSearchNames(c: ColleagueBrief): string[] {
  return personSearchNames(fromWireNames(c));
}

export function colleaguesRequestPath(keyword: string, limit = COLLEAGUES_LIMIT): string {
  return `${COLLEAGUES_PATH}?keyword=${encodeURIComponent(keyword)}&limit=${limit}`;
}

function isColleague(value: unknown): value is ColleagueBrief {
  if (typeof value !== "object" || value === null) return false;
  const username = (value as { username?: unknown }).username;
  return typeof username === "string" && username.length > 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function listFrom(raw: unknown[], truncatedLayer: Record<string, unknown> | null): ColleagueList {
  return { items: raw.filter(isColleague), truncated: truncatedLayer?.truncated === true };
}

/**
 * 外部响应先当 unknown 校验；不认识的形状返回空列表，绝不抛异常。
 * 优先级：信封 `data.items` → 顶层 `items` → `data` 数组 → 裸数组。
 * `truncated` 只从 items 所在的那一层读。
 */
export function parseColleagueResponse(resp: unknown): ColleagueList {
  const record = asRecord(resp);
  const data = asRecord(record?.data);
  if (data && Array.isArray(data.items)) return listFrom(data.items, data);
  if (record && Array.isArray(record.items)) return listFrom(record.items, record);
  if (record && Array.isArray(record.data)) return listFrom(record.data, null);
  if (Array.isArray(resp)) return listFrom(resp, null);
  return { items: [], truncated: false };
}

/** UB 信封带了 `code` 且不是成功码时返回该 code；没有 code（非信封形状）或成功时返回 null。 */
export function envelopeFailureCode(resp: unknown): string | null {
  const code = asRecord(resp)?.code;
  if (code === undefined || code === null || code === USER_BACKEND_CODE.OK) return null;
  return String(code);
}

/** 只取状态码（`… (HTTP 404)`）或错误名，不记响应体与 token。 */
function failureCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return /HTTP (\d{3})/.exec(error.message)?.[1] ?? error.name;
}

/**
 * 个人身份（Q-305 §5）没有同事：@同事、派活选人、转发收件人都拿到 `unavailable`，不发请求。
 * 个人会话本来就没有企业 token，这里再显式看一次身份，免得以后 token 来源变了把入口带出来。
 */
export async function fetchColleagueList(keyword: string): Promise<ColleagueFetchResult> {
  if (authManager.isPersonalSession?.() || !authManager.getEnterpriseToken()) {
    return { status: "unavailable" };
  }
  try {
    const resp = await apiClient.getEnterprise<unknown>(colleaguesRequestPath(keyword));
    const businessCode = envelopeFailureCode(resp);
    if (businessCode !== null) {
      logger.warn("[chat] colleague list load failed", { code: businessCode });
      return { status: "failed" };
    }
    return { status: "ok", ...parseColleagueResponse(resp) };
  } catch (error) {
    logger.warn("[chat] colleague list load failed", { status: failureCode(error) });
    return { status: "failed" };
  }
}
