/**
 * 定时工作流「看过」的逐条记法（纯函数；消息中心里一条一条点「知道了」）。
 *
 * 每个任务有一条看过时间（水位），它之前的运行都算看过。水位之后单独看过的记 runId；
 * 从水位往后连着都看过了，就把水位推到那里、对应的单记删掉。所以单记只留水位之后、
 * 前面还隔着没看过的那几条，不会越攒越多。结束时间相同的几次要都看过才一起越过。
 */

export interface RunFinish {
  runId: string;
  finishedAtMs: number;
}

export interface TaskSeen {
  /** 水位（毫秒）；还没同步过的任务为 `undefined`，此时没有新运行，也不记。 */
  seenAt: number | undefined;
  /** 水位之后单独看过的 runId。 */
  acked: readonly string[];
}

/**
 * 把 `runIds` 记为看过。
 * @param fresh 这个任务水位之后所有已结束的定时运行，**必须含已单独看过的**：不在这里的单记会被丢掉。
 */
export function applyRunAck(
  current: TaskSeen,
  fresh: readonly RunFinish[],
  runIds: readonly string[],
): TaskSeen {
  if (current.seenAt === undefined) return current;
  const acked = new Set([...current.acked, ...runIds]);
  const ordered = [...fresh].sort((a, b) => a.finishedAtMs - b.finishedAtMs);
  const firstOpen = ordered.find((run) => !acked.has(run.runId));
  const limit = firstOpen?.finishedAtMs ?? Number.POSITIVE_INFINITY;
  let seenAt = current.seenAt;
  for (const run of ordered) {
    if (run.finishedAtMs >= limit) break;
    seenAt = Math.max(seenAt, run.finishedAtMs);
  }
  const rest = ordered
    .filter((run) => acked.has(run.runId) && run.finishedAtMs > seenAt)
    .map((run) => run.runId);
  return { seenAt, acked: rest };
}
