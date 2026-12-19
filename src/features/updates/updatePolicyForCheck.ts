/**
 * 检查更新时读策略的那一支，从 `updateStore.ts` 拆出守行数基线（只降不升）。
 */
import type { UpdateTarget } from "../../api/updateTarget";
import { logger } from "../../platform/log";
import { resolvePolicyDelivery, type PolicyDelivery } from "./deviceRollout";
import { readUpdatePolicy, type UpdatePolicy } from "./staticUpdatePolicy";

/**
 * 读策略，顺带算好策略里那一版在本机怎么推。整个过程和 updater 检查并行，
 * 这样检查结果回来后到「这次结果是否作废」的判断之间只剩向宿主读已就绪安装包这一次等待。
 * 策略读不到按推荐更新处理。
 */
export async function readPolicyForCheck(
  currentVersion: string,
  updateTarget: UpdateTarget,
): Promise<{ policy: UpdatePolicy | null; policyDelivery: PolicyDelivery | null }> {
  let policy: UpdatePolicy | null = null;
  try {
    policy = await readUpdatePolicy(currentVersion, updateTarget);
  } catch (error) {
    logger.warn(`读取更新策略失败，按推荐更新处理: ${String(error)}`);
  }
  return { policy, policyDelivery: await resolvePolicyDelivery(policy) };
}
