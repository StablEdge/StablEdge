/**
 * 后台子代理 / 终端等待在跑名单里的一项（sidecar 快照的形状）。
 *
 * 叶子模块：`backgroundSubagentStore` 与 `sleepWokenTracker` 都用它，放在这里断开两者之间的模块循环。
 */
export interface BackgroundWorkerSummary {
  worker_id: string;
  /** `subagent`（默认）或 `terminal`（终端后台等待）。 */
  kind?: string;
  shell_id?: string;
  name: string;
  title: string;
  status: string;
  started_at_ms: number;
}
