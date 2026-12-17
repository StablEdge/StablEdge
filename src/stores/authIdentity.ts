export interface BackendIdentity {
  userId: string;
  tenantId: string;
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function identityFromRecord(record: Record<string, unknown>): BackendIdentity | null {
  // 新契约：user_uuid + company_uuid。旧 JWT 仍可能只有 sub / tenant_id / 整数 uid。
  const userId = firstString(record.user_uuid, record.user_id, record.id, record.uid, record.sub);
  if (!userId) return null;
  const tenantId =
    firstString(record.company_uuid, record.tenant_id, record.tenantId, record.tid) || "default";
  return { userId, tenantId };
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const encoded = token.split(".")[1];
    if (!encoded) return null;
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

/** 只读取新身份契约中的稳定 UUID；不得回落到 legacy sub/user_id。 */
export function canonicalUserUuidFromJwt(token: string): string {
  const payload = decodeJwtPayload(token);
  return payload ? firstString(payload.user_uuid) : "";
}

/**
 * 返回同一份已校验 JWT 中与稳定 UUID 并存的旧用户 ID。
 * 只有 token 自带的 user_uuid 与登录响应一致时才建立别名，禁止按用户名猜测。
 */
export function legacyUserIdFromJwt(token: string, canonicalUserUuid: string): string {
  const payload = decodeJwtPayload(token);
  if (!payload) return "";
  const tokenUuid = firstString(payload.user_uuid);
  if (!tokenUuid || tokenUuid !== canonicalUserUuid.trim()) return "";
  const legacy = firstString(payload.user_id, payload.id, payload.uid, payload.sub);
  return legacy && legacy !== tokenUuid ? legacy : "";
}

/** Stable OIDC issuer used as part of the Host principal key. */
export function authIssuerFromJwt(token: string): string {
  const payload = decodeJwtPayload(token);
  return payload ? firstString(payload.iss) : "";
}

/** 从已校验的后端 JWT 中提取本地数据隔离身份；缺失时 fail-closed。 */
export function backendIdentityFromJwt(token: string): BackendIdentity | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  return identityFromRecord(payload);
}

/**
 * 兼容登录响应、企业切换响应、以及旧 `/auth/me` envelope。
 * 优先读 `user_uuid` / `company_uuid`（企业认证一期），再回落到整数 uid / tenant_id。
 */
export function backendIdentityFromResponse(value: unknown): BackendIdentity | null {
  if (!value || typeof value !== "object") return null;
  const root = value as Record<string, unknown>;
  const data =
    root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : null;
  const candidates: unknown[] = [
    root,
    root.user,
    root.company,
    root.profile,
    data,
    data?.user,
    data?.company,
  ];
  let userId = "";
  let tenantId = "";
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const record = candidate as Record<string, unknown>;
    const identity = identityFromRecord(record);
    if (identity) {
      if (!userId) userId = identity.userId;
      if (!tenantId || tenantId === "default") tenantId = identity.tenantId;
      continue;
    }
    const nestedTenant = firstString(
      record.company_uuid,
      record.tenant_id,
      record.tenantId,
      record.tid,
    );
    if (nestedTenant && (!tenantId || tenantId === "default")) tenantId = nestedTenant;
  }
  return userId ? { userId, tenantId: tenantId || "default" } : null;
}
