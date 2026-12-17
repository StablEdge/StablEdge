import type { CompanyContext } from "../api/auth/userBackend";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import { saveSelectedCompany, type SelectedCompany } from "./selectedCompany";

/**
 * 恢复登录时挑企业，localStorage 里「记住的企业」读不到时用宿主当前身份兜底。
 *
 * 记住的企业存在 WebView 的 localStorage 里，Linux WebKitGTK 被强杀后、Windows 上
 * WebView2 数据被清或损坏后都可能读空；多企业账号这时会被清会话、踢到选企业页。宿主
 * 的 active identity 存在 system.db，不受影响：`tenant_id` 是上次建立企业会话时写入
 * 的企业标识（`identityAfterCompany`：企业 JWT 的 `company_uuid`，缺失时为
 * `company.companyUuid`），`user_id` 是账号稳定 UUID。宿主不存 `companyUserUuid`，
 * 所以只能按 `companyUuid` 匹配，同一企业有多条归属时视为匹配不上。
 */

/** 脱敏日志 tag。 */
export const RESTORE_COMPANY_LOG = {
  FALLBACK_HIT: "[auth] restore company fallback hit",
  SELECTION_REQUIRED: "[auth] restore company selection required",
} as const;

/** 脱敏日志字段名：只记布尔值和个数，不记 uuid、用户名、企业名或 token。 */
export const RESTORE_COMPANY_LOG_FIELD = {
  HAS_REMEMBERED: "hasRemembered",
  REMEMBERED_USER_MATCH: "rememberedUserMatch",
  LISTED_COUNT: "listedCount",
  FALLBACK_TRIED: "fallbackTried",
  FALLBACK_HIT: "fallbackHit",
} as const;

/** 读宿主当前身份，在 `listed` 里找唯一对得上的企业；读失败、读到空或对不上都返回 null。 */
async function companyFromHostIdentity(
  userUuid: string,
  listed: CompanyContext[],
): Promise<CompanyContext | null> {
  let identity: { user_id?: unknown; tenant_id?: unknown } | null | undefined;
  try {
    identity = await invokeCmd(CMD.AUTH_GET_ACTIVE_IDENTITY);
  } catch {
    return null;
  }
  if (!identity || identity.user_id !== userUuid.trim()) return null;
  const tenantId = identity.tenant_id;
  if (typeof tenantId !== "string" || !tenantId) return null;
  const matches = listed.filter((item) => item.companyUuid === tenantId);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * 恢复路径的选企逻辑。返回 null 且 `listed` 多于一条时，调用方进选企业页。
 *
 * 1. 记住的企业属于当前账号且仍在 `listed` 里：用它；
 * 2. 只有一个企业：用它；
 * 3. 记住的企业为空或不属于当前账号：读一次宿主当前身份兜底，命中后写回 localStorage；
 * 4. 其余情况返回 null，原有的清理和选企业流程不变。
 */
export async function pickRestoredCompany(
  userUuid: string,
  remembered: SelectedCompany | null,
  listed: CompanyContext[],
): Promise<CompanyContext | null> {
  const rememberedUserMatch = remembered?.userUuid === userUuid;
  const byRemembered = listed.find(
    (item) =>
      remembered?.userUuid === userUuid && item.companyUserUuid === remembered.companyUserUuid,
  );
  if (byRemembered) return byRemembered;
  if (listed.length === 1) return listed[0];
  if (listed.length === 0) return null;

  const fallbackTried = !rememberedUserMatch;
  const fallback = fallbackTried ? await companyFromHostIdentity(userUuid, listed) : null;
  const fields = {
    [RESTORE_COMPANY_LOG_FIELD.HAS_REMEMBERED]: remembered !== null,
    [RESTORE_COMPANY_LOG_FIELD.REMEMBERED_USER_MATCH]: rememberedUserMatch,
    [RESTORE_COMPANY_LOG_FIELD.LISTED_COUNT]: listed.length,
    [RESTORE_COMPANY_LOG_FIELD.FALLBACK_TRIED]: fallbackTried,
    [RESTORE_COMPANY_LOG_FIELD.FALLBACK_HIT]: fallback !== null,
  };
  if (!fallback) {
    logger.warn(RESTORE_COMPANY_LOG.SELECTION_REQUIRED, fields);
    return null;
  }
  // 用 warn 不用 info：info 在发布版不进 host.log；记住的企业丢失本身就是要在用户机器上复盘的异常。
  logger.warn(RESTORE_COMPANY_LOG.FALLBACK_HIT, fields);
  saveSelectedCompany({
    userUuid,
    companyUuid: fallback.companyUuid,
    companyUserUuid: fallback.companyUserUuid,
  });
  return fallback;
}
