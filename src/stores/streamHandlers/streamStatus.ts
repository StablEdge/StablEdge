import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";

/**
 * 状态条文本可以是 i18n 引用 `@i18n:<key>[:<arg>...]`，在渲染时按当前语言翻译。
 * sidecar 的 `status` 帧也走这个格式（见 python/app/api/agent/sse.py
 * `STATUS_I18N_PREFIX`），两端前缀必须一致。
 */
export const STATUS_I18N_PREFIX = "@i18n:";
export const STATUS_I18N_ARG_SEPARATOR = ":";

export function statusI18nRef(key: string, ...args: Array<string | number>): string {
  return STATUS_I18N_PREFIX + [key, ...args].join(STATUS_I18N_ARG_SEPARATOR);
}

/**
 * 状态文案按帧所属线程写进 `statusTextByThread`。旧字段 `statusText` 只在该线程就是
 * 当前正在看的线程时同步；没有选中线程（草稿视图）时不写——否则后台线程的状态会
 * 出现在用户正在看的草稿里。
 */
export function threadStatusPatch(
  state: ChatState,
  threadId: string,
  statusText: string | null,
): Pick<ChatState, "statusTextByThread" | "statusText"> {
  return {
    statusTextByThread: {
      ...state.statusTextByThread,
      [threadId]: statusText,
    },
    statusText: state.activeThreadId === threadId ? statusText : state.statusText,
  };
}

export function setThreadStatus(ctx: StreamContext, statusText: string | null) {
  ctx.set((state) => threadStatusPatch(state, ctx.threadId, statusText));
}
