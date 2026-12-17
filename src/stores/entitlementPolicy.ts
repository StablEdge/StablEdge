/**
 * 权益 store 的节奏和分类常量（从 `enterpriseEntitlementStore` 拆出，Q-305 加个人码）。
 */
import { DAB_ERROR_CODE } from "../entities/errors";

/**
 * 结算挂起的后台确认节奏：前几轮快查（UB 抖动通常秒级恢复），之后每 60s 一次，总窗口约
 * 10 分钟——覆盖 DAB outbox 的重试上限（8 次、退避封顶 300s）。整个过程**不阻塞发送**，
 * 只更新额度快照与"结算确认中"提示；窗口耗尽仍未落地时主动解除挂起提示（服务端 outbox
 * 会继续补投，下一次 `done.quota` / 刷新准入会把最新额度带回来），绝不让用户停在一个
 * 只有退出账号才能清掉的状态。
 */
export const ACCOUNTING_RECOVERY_DELAYS_MS: readonly number[] = [
  2_000,
  5_000,
  10_000,
  30_000,
  ...Array.from({ length: 9 }, () => 60_000),
];

/**
 * 准入刷新**瞬时**失败（UB / DAB 不可达、5xx、未知错误）后的后台重查节奏。刷新失败本身
 * 不再把 `canUseAgent` / `canStartInference` 拍成 false——那正是"计费/准入服务抖动 → 整个
 * 客户端锁死 → 只能重启"的根因；服务端每次推理仍会独立做准入（DAB fail-closed），
 * 客户端无需重复拦截。
 */
export const ENTITLEMENT_RECHECK_DELAYS_MS: readonly number[] = [
  5_000,
  15_000,
  60_000,
  ...Array.from({ length: 5 }, () => 120_000),
];

/**
 * 服务端权威拒绝：这些码代表"明确不允许"，而不是"暂时查不到"，必须 fail-closed，也不进后台
 * 重查。个人对话没放开（`PERSONAL_CHAT_NOT_ENABLED`）同属此类：拿不到权益不算加载失败。
 */
export const AUTHORITATIVE_DENIAL_CODES: ReadonlySet<string> = new Set([
  DAB_ERROR_CODE.QUOTA_EXHAUSTED,
  DAB_ERROR_CODE.DESKTOP_PRODUCT_DISABLED,
  DAB_ERROR_CODE.AGENT_ACCESS_DENIED,
  DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED,
  DAB_ERROR_CODE.NO_AVAILABLE_MODELS,
  DAB_ERROR_CODE.USER_NOT_USABLE,
  DAB_ERROR_CODE.USER_IDENTITY_REQUIRED,
]);

/** 这些拒绝之后还能用别的 Agent 功能（只是不能发起推理），`canUseAgent` 保持原值。 */
export const INFERENCE_ONLY_DENIAL_CODES: ReadonlySet<string> = new Set([
  DAB_ERROR_CODE.QUOTA_EXHAUSTED,
  DAB_ERROR_CODE.NO_AVAILABLE_MODELS,
]);

export function scopeKeyOf(userUuid: string, scopeId: string): string {
  return `${userUuid}:${scopeId}`;
}
