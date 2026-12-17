/**
 * 对话滚动/窗口行为追踪（仅 dev）。
 *
 * 每条记录经 `logger.info` 以 `[chat:trace]` 前缀桥接到 Host 日志（frontend_dev），
 * 用来在真机上复盘"谁在什么时候改了 scrollTop / 窗口"。
 * 生产构建为空函数；dev 下可通过 `STORAGE_KEY.DEV_CHAT_TRACE` 关闭。
 */
import { logger } from "../../../platform/log";
import { STORAGE_KEY } from "../../../platform/storage";

export const CHAT_TRACE_PREFIX = "[chat:trace]";

function enabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY.DEV_CHAT_TRACE) !== "0";
  } catch {
    return true;
  }
}

export function chatTrace(event: string, data?: Record<string, unknown>): void {
  if (!enabled()) return;
  logger.info(`${CHAT_TRACE_PREFIX} ${event}`, data ?? {});
}

/** 读取滚动容器的几何快照，供追踪记录附带。 */
export function scrollSnapshot(el: HTMLElement | null): Record<string, number> {
  if (!el) return {};
  return {
    scrollTop: Math.round(el.scrollTop),
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  };
}
