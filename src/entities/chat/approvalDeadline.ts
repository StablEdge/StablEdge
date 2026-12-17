/**
 * 确认卡（`tool_permission`）的绝对截止时间：段的 `createdAt`（前端收到事件建段时用本机时钟写入，
 * 与 `Date.now()` 同一个钟）+ `metadata.timeoutSeconds`（sidecar 发卡那一刻下发的相对秒数）。
 *
 * 卡片、侧栏 / 标签角标、提醒条、加载自愈、手机限时都按这一份算，不再从组件挂载时刻倒数：
 * 卡片重新挂载、过几个小时才打开，截止时间都不变。
 */

const MS_PER_SECOND = 1000;

/** 截止时间（Unix 毫秒）；缺 `createdAt`、没给秒数或秒数 ≤ 0 时不限时，返回 null。 */
export function approvalDeadlineAt(createdAt: unknown, timeoutSeconds: unknown): number | null {
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0) return null;
  if (typeof timeoutSeconds !== "number" || !Number.isFinite(timeoutSeconds)) return null;
  if (timeoutSeconds <= 0) return null;
  return createdAt + timeoutSeconds * MS_PER_SECOND;
}

/** 判过期只用到段上的这两样。 */
export type ApprovalDeadlineSource = {
  createdAt?: unknown;
  metadata?: Record<string, unknown> | null;
};

export function approvalDeadlineOf(source: ApprovalDeadlineSource): number | null {
  return approvalDeadlineAt(source.createdAt, source.metadata?.timeoutSeconds);
}

/**
 * 是否已过截止时间（刚好到点即算过期，与卡片倒数到 0 同口径）。
 * `untimed`：这一类被设为不限时（或截止时间已被 sidecar 撤掉），不按时间判过期。
 * 只看时间，不看 status；要不要只算 pending 由调用方决定。
 */
export function isApprovalOverdue(
  source: ApprovalDeadlineSource,
  now: number,
  untimed = false,
): boolean {
  if (untimed) return false;
  const deadline = approvalDeadlineOf(source);
  return deadline !== null && now >= deadline;
}

/**
 * 某类别被 sidecar 确认改成不限时的那些时刻里，有没有落在这张卡还活着的时候（`[createdAt, deadline)`）。
 * 有：sidecar 当时已撤掉这张卡的截止时间，之后改回限时也不恢复，卡一直有效。
 * 没有（全在创建之前，或在截止时间之后）：卡照样按截止时间过期——截止时间早于改成不限时的时刻，
 * sidecar 那时已经把卡取消了。与手机端 `bridgeTimeout` 的 released 语义一致。
 */
export function releasedWhileAlive(
  releases: readonly number[] | undefined,
  createdAt: number,
  deadline: number,
): boolean {
  return (releases ?? []).some((at) => at >= createdAt && at < deadline);
}
