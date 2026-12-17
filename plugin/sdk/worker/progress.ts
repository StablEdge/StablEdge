/**
 * `worker.progress`（0.4.5）：Worker 在一次 `worker.invoke` 处理过程中给宿主报进度。
 * 宿主只把它转给发起这次调用的界面实例，每次调用每 100 ms 最多投一条，窗口内多出的丢弃，
 * 最后一条不保证送达；进度不延长调用超时。
 *
 * 非法输入不会让调用失败：非有限数按 0 处理，超出 [0,1] 的值被钳到边界，
 * message 按字符数截到 `PROGRESS_MESSAGE_MAX_CHARS`（与宿主登记册的 maxLength 一致）。
 */

export const PROGRESS_MIN = 0;
export const PROGRESS_MAX = 1;
export const PROGRESS_MESSAGE_MAX_CHARS = 1024;

export interface WorkerProgressNotification {
  jsonrpc: "2.0";
  method: "worker.progress";
  params: {
    /** 本次 `worker.invoke` 的 JSON-RPC id；宿主据此认这次调用。 */
    request_id: string;
    progress: number;
    message?: string;
  };
}

export type WorkerProgressReporter = (value: number, message?: string) => void;

/** 非有限数归 0，其余钳到 [0,1]。 */
export function normalizeProgress(value: number): number {
  if (!Number.isFinite(value)) return PROGRESS_MIN;
  return Math.min(PROGRESS_MAX, Math.max(PROGRESS_MIN, value));
}

/** 按字符（码点）截断，避免截出半个代理对。 */
export function truncateProgressMessage(message: string): string {
  return Array.from(message).slice(0, PROGRESS_MESSAGE_MAX_CHARS).join("");
}

/** 为一次调用构造 `context.progress`：写出不带 `id` 的通知帧。 */
export function createProgressReporter(
  requestId: string,
  send: (frame: WorkerProgressNotification) => void,
): WorkerProgressReporter {
  return (value, message) => {
    const params: WorkerProgressNotification["params"] = {
      request_id: requestId,
      progress: normalizeProgress(value),
    };
    if (message !== undefined) params.message = truncateProgressMessage(message);
    send({ jsonrpc: "2.0", method: "worker.progress", params });
  };
}
