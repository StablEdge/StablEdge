/**
 * 准入快照接口：StablEdge Me 的实现（Me 没有账号登录，也就没有准入接口可调）。
 * me 档构建时 vite.config.ts 把 `api/entitlement` 指到这里，导出开源树时替换团队版的同名文件。
 * 登录流程在 Me 不会走到这里；万一调到，按「拿不到准入」失败。
 */
import type { DesktopEntitlement } from "../entities/quota/desktopEntitlement";

const UNAVAILABLE = "entitlement is not available in this edition";

export async function fetchEntitlement(): Promise<DesktopEntitlement> {
  throw new Error(UNAVAILABLE);
}

export async function fetchEntitlementWithToken(
  _enterpriseToken: string,
): Promise<DesktopEntitlement> {
  throw new Error(UNAVAILABLE);
}
