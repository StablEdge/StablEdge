/**
 * proactive refresh 的时序算术。
 *
 * 从 `AuthManager` 抽出来的理由有两条：一是那边贴着 500 行硬上限
 * （`check:structure` 的 `loc-hard-not-listed`），二是这套"什么时候再试"的算术是
 * 纯函数，单独放才测得动——它一旦算错，用户侧表现是被准点踢下线。
 */

/** 提前多久刷新 access token（早于过期时间）。 */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** 任何一次刷新调度的下限，防止贴着过期时间陷入高频重试。 */
export const MIN_REFRESH_MS = 30 * 1000;

// 退避窗口。触发场景：`/auth/refresh` 暂时不可达（网络抖动、后端 5xx、Tauri + HTTP
// 跨站 cookie 丢失等）。临时失败即使发生在 access token 过期后也继续退避重试，只有
// 后端明确判定 refresh 凭据失效才登出。
const REFRESH_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
// 兜底延迟：token 快过期但重试窗口算出来过小时用它托底。
const REFRESH_FALLBACK_DELAY_MS = 30_000;

/** 首次 proactive 刷新的延迟：过期前 `REFRESH_MARGIN_MS` 触发。 */
export function initialRefreshDelayMs(exp: number, now: number): number {
  return Math.max(exp - now - REFRESH_MARGIN_MS, MIN_REFRESH_MS);
}

/**
 * 第 `attempt` 次失败后的下一次重试延迟。
 *
 * token 还没过期时会把延迟压在"过期前 5 秒"以内——过期后再刷新虽然仍被允许（后端认
 * 的是 refresh token），但白白留出一段请求会 401 的空窗。
 */
export function nextRefreshDelayMs(attempt: number, exp: number, now: number): number {
  const base =
    REFRESH_RETRY_DELAYS_MS[attempt] ??
    REFRESH_RETRY_DELAYS_MS[REFRESH_RETRY_DELAYS_MS.length - 1] ??
    REFRESH_FALLBACK_DELAY_MS;
  if (now >= exp) return Math.max(MIN_REFRESH_MS, base);
  const timeLeft = exp - now;
  return Math.max(
    MIN_REFRESH_MS,
    Math.min(base, Math.max(timeLeft - 5_000, REFRESH_FALLBACK_DELAY_MS)),
  );
}
