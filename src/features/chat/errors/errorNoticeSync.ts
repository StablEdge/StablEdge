/**
 * 错误条同步到宿主 `thread_error_notice`：出现 / 被替换时上报结构化报告，消失时清掉，
 * 供 `conversation(action="status")` 原样返回。
 *
 * 同一对话的上报与清除按出现顺序串行（报告要先异步补齐版本信息），避免「先清后报」
 * 把已关闭的错误条又写回去。宿主广播的 `thread_error_notice_changed` 前端不订阅：
 * 错误条只在本窗口内存里展示，别的窗口不需要据此改 UI。
 */
import { captureAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { ChatErrorNotice } from "../../../stores/chatState";
import { resolveNoticeReport } from "./noticeReportText";

export const ERROR_NOTICE_SYNC_LOG_TAG = "[chat:error-notice-sync]";

type NoticeMap = Readonly<Record<string, ChatErrorNotice | undefined>>;

export interface ErrorNoticeSyncDeps {
  invoke: typeof invokeCmd;
  resolveReport: typeof resolveNoticeReport;
  onError: (error: unknown) => void;
}

async function reportNotice(
  deps: ErrorNoticeSyncDeps,
  threadId: string,
  notice: ChatErrorNotice,
): Promise<void> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  const report = await deps.resolveReport(notice, threadId);
  await deps.invoke(CMD.THREAD_ERROR_NOTICE_REPORT, {
    threadId,
    streamId: notice.streamId,
    code: notice.detail.code,
    reportJson: JSON.stringify(report),
    createdAtMs: notice.createdAt,
    scopeToken,
  });
}

async function clearNotice(deps: ErrorNoticeSyncDeps, threadId: string): Promise<void> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  await deps.invoke(CMD.THREAD_ERROR_NOTICE_CLEAR, { threadId, scopeToken });
}

function defaultOnError(error: unknown): void {
  // 不经 platform/log：大量测试只部分 mock 了它；同步失败只影响 status 的 error 字段。
  console.warn(ERROR_NOTICE_SYNC_LOG_TAG, error);
}

/**
 * 比较前后两份 `errorNoticeByThread`，把差异同步给宿主。返回的函数挂在 store subscribe 上；
 * `idle()` 供测试等待队列排空。
 */
export function createErrorNoticeSync(overrides: Partial<ErrorNoticeSyncDeps> = {}) {
  const deps: ErrorNoticeSyncDeps = {
    invoke: invokeCmd,
    resolveReport: resolveNoticeReport,
    onError: defaultOnError,
    ...overrides,
  };
  const tails = new Map<string, Promise<void>>();

  function enqueue(threadId: string, run: () => Promise<void>) {
    const previous = tails.get(threadId) ?? Promise.resolve();
    const next = previous.then(run).catch(deps.onError);
    tails.set(threadId, next);
    void next.then(() => {
      if (tails.get(threadId) === next) tails.delete(threadId);
    });
  }

  function sync(next: NoticeMap, previous: NoticeMap) {
    if (next === previous) return;
    for (const [threadId, notice] of Object.entries(next)) {
      if (!notice || notice === previous[threadId]) continue;
      enqueue(threadId, () => reportNotice(deps, threadId, notice));
    }
    for (const [threadId, notice] of Object.entries(previous)) {
      if (!notice || next[threadId]) continue;
      enqueue(threadId, () => clearNotice(deps, threadId));
    }
  }

  sync.idle = async () => {
    while (tails.size > 0) await Promise.all([...tails.values()]);
  };
  return sync;
}
