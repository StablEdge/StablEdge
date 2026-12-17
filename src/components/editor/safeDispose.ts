import { logger } from "../../platform/log";

/**
 * 逐个释放，单个失败不影响其余，异常一律吞掉只记日志。
 *
 * 卸载期抛出的异常**接不住**：子树内部的 ErrorBoundary 自己也在被卸载，异常会一路
 * 冒到 `WindowErrorBoundary`，把整片工作区打成"窗口渲染异常"错误页——用户看到的
 * `Encountered errors while disposing of store` 就是 Monaco `DisposableStore` 聚合
 * 出来的那条，源头往往只是某个 model/编辑器已被提前释放这类无害竞态。
 *
 * 编辑器与终端的卸载几乎都发生在用户看不见的时机（审批面板让位、标签关闭、历史轮次
 * 折叠成批卸载），为一次释放竞态白掉整个窗口是完全不划算的，所以这里统一兜住。
 */
export function safeDisposeAll(disposables: Array<{ dispose: () => void } | null>): void {
  for (const item of disposables) {
    if (!item) continue;
    try {
      item.dispose();
    } catch (err) {
      logger.warn("[editor] dispose failed:", err);
    }
  }
}

/** 单个释放的糖，语义同 `safeDisposeAll`。 */
export function safeDispose(disposable: { dispose: () => void } | null | undefined): void {
  if (!disposable) return;
  safeDisposeAll([disposable]);
}
