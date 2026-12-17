/**
 * 这次授权涉及的全部 Worker：给了 `workerIds` 用它，否则只有 `workerId` 一个。
 * 参数写成结构类型、不从 WorkerPolicyGrantDialog 引 PendingPolicy：弹窗本身也要用这个函数，
 * 互相引用会被 check:circular 判成环（madge 不区分类型引用）。
 */
export function pendingWorkerIds(pending: {
  workerId: string;
  workerIds?: readonly string[];
}): readonly string[] {
  return pending.workerIds && pending.workerIds.length > 0 ? pending.workerIds : [pending.workerId];
}
