/**
 * 窗口级未捕获异常的日志（前端空值审查 A6）：React 错误边界只接渲染期异常，
 * 事件回调、定时器、未 await 的 Promise 里抛的错原来只进控制台，日志里查不到。
 * 这里只记日志，不改变默认行为（不 preventDefault），不弹任何界面。
 */
import { logger } from "../../platform/log";

const LOG_TAG = "[window-error]";

/** 浏览器自己报的良性提示，记成 warn，免得淹没真正的错误。 */
const BENIGN_ERROR_MESSAGES = [
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
] as const;

let installed = false;

function isBenign(message: string): boolean {
  return BENIGN_ERROR_MESSAGES.some((benign) => message.includes(benign));
}

function onWindowError(event: ErrorEvent) {
  const message = event.message || "";
  if (isBenign(message)) {
    logger.warn(`${LOG_TAG} ${message}`);
    return;
  }
  logger.error(`${LOG_TAG} uncaught error`, event.error ?? message, {
    source: event.filename,
    line: event.lineno,
    column: event.colno,
  });
}

function onUnhandledRejection(event: PromiseRejectionEvent) {
  logger.error(`${LOG_TAG} unhandled promise rejection`, event.reason);
}

/** 整个页面生命周期只装一次；重复调用无副作用。 */
export function installGlobalErrorLogging(target: Window = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener("error", onWindowError);
  target.addEventListener("unhandledrejection", onUnhandledRejection);
}
