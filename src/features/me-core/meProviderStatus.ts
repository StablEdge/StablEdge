/** 供应商行的状态推导：被拦的地址、测试结果文案。 */
import { MeConfigError } from "./meCoreApi";
import {
  ME_CORE_ERROR,
  ME_RESOURCE_STATUS,
  type MeBlockedOrigin,
  type MeProvider,
  type MeTestResult,
} from "./meCoreTypes";

/** 被拦的 Key 与地址：优先 `blocked[]`，老核心只给第一把（last_error 本身）。 */
export function blockedOrigins(provider: MeProvider): MeBlockedOrigin[] {
  const last = provider.last_error;
  if (provider.status !== ME_RESOURCE_STATUS.PENDING_TRUST || !last) return [];
  const list = last.blocked?.length
    ? last.blocked
    : last.key_ref
      ? [{ key_ref: last.key_ref, origin: last.origin ?? null }]
      : [];
  return list.filter((item) => item.origin);
}

/**
 * 地址未确认、却没有可逐条信任的被拦记录时（老核心不给 origin，或 Key 是核心没在跑时保存的、D10 没登记上），
 * 退回整供应商确认：`origin` 是核心算出的生效地址，为 null 表示供应商还没有地址，只能提示。
 * 不是这种情况时返回 null。
 */
export function providerTrustFallback(provider: MeProvider): { origin: string | null } | null {
  if (provider.status !== ME_RESOURCE_STATUS.PENDING_TRUST) return null;
  if (blockedOrigins(provider).length) return null;
  return { origin: provider.effective_origin?.trim() || null };
}

/** 测试请求本身失败（非 2xx、连不上核心）时折成一条「没通过」的结果，不和前面已经成功的保存混在一起报错。 */
export function testFailure(reason: unknown): MeTestResult {
  return {
    ok: false,
    error: {
      category: reason instanceof MeConfigError ? reason.code : undefined,
      message: reason instanceof Error ? reason.message : String(reason),
    },
  };
}

export function testResultText(
  t: (key: string, options?: Record<string, unknown>) => string,
  result: MeTestResult,
): string {
  if (result.ok) return t("meCore.provider.testOk", { ms: result.latency_ms ?? 0 });
  if (result.error?.category === ME_CORE_ERROR.TEST_NOT_SUPPORTED)
    return t("meCore.provider.testNotSupported");
  return t("meCore.provider.testFailed", {
    message: result.error?.message || result.error?.category || "",
  });
}
