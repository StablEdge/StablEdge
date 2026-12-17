/**
 * 主对话流里子代理正文 / 思考增量（`worker_token` / `worker_thinking`）合帧（Q-286 1c）。
 *
 * 原先每个 token 都直接写一次 store，还要拷贝一遍子线程的整个段数组；子代理一多，这是写 store
 * 最频繁的来源，主对话正在看时也一样。这里照 `streamTextBuffer` 的做法，按父对话把增量攒进
 * 时间窗：父对话或子线程在屏幕上用 `STREAM_SUBAGENT_TEXT_FLUSH_MS`，否则用后台窗口。
 *
 * 只给主对话的流分发（`streamHandlers/index.ts`）用：它保证父对话的任何其他事件（子代理工具帧、
 * done…）处理前先冲刷这里（见 `streamNotifyPolicy.flushStreamBuffersBefore`），子线程里的段顺序
 * 与逐帧写入时一致。后台子代理的补帧直接调 `streamSubagent` 的 handler，不经过这里。
 * 写 store 的函数由分发表传入（即 `streamSubagent.appendSubagentSegment`），本文件不反向引用它。
 */
import { subagentThreadId } from "../../entities/chat/types";
import { streamFlushDelay, writeForStream } from "./streamFlushWindow";
import type { StreamContext } from "./streamSegments";

/** 子代理增量的合帧窗口（ms），与主对话正文一致。 */
export const STREAM_SUBAGENT_TEXT_FLUSH_MS = 50;

export type SubagentTextSegType = "assistant_final" | "thinking";

/** 写一段子代理增量到子线程。 */
export type SubagentTextWriter = (
  ctx: StreamContext,
  subThreadId: string,
  workerId: string,
  segType: SubagentTextSegType,
  text: string,
) => void;

/** worker 帧所属的子线程：复用实例时帧带 instance_thread_id，否则按 worker_id 派生。 */
export function subagentFrameThreadId(evt: Record<string, unknown>, workerId: string): string {
  const instance = typeof evt.instance_thread_id === "string" && evt.instance_thread_id;
  return instance || subagentThreadId(workerId);
}

/** 同一子线程、同一 worker、同类型的连续增量合成一段；任一项变了另起一段，保持到达顺序。 */
interface SubagentTextRun {
  subThreadId: string;
  workerId: string;
  segType: SubagentTextSegType;
  text: string;
}

interface PendingSubagentText {
  ctx: StreamContext;
  write: SubagentTextWriter;
  runs: SubagentTextRun[];
  timer: ReturnType<typeof setTimeout> | null;
}

const _pending = new Map<string, PendingSubagentText>();

function writeOut(entry: PendingSubagentText) {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const { ctx, write, runs } = entry;
  entry.runs = [];
  for (const run of runs) {
    writeForStream(
      ctx,
      () => write(ctx, run.subThreadId, run.workerId, run.segType, run.text),
      run.subThreadId,
    );
  }
}

/** 缓冲一段子代理增量；到窗口期或被冲刷时才真正写 store。 */
export function bufferSubagentText(
  ctx: StreamContext,
  subThreadId: string,
  workerId: string,
  segType: SubagentTextSegType,
  chunk: string,
  write: SubagentTextWriter,
) {
  if (!chunk) return;
  const key = ctx.threadId;
  let entry = _pending.get(key);
  // 同一父对话换了监听上下文（新一轮）：先把旧的写完再攒新的。
  if (entry && entry.ctx !== ctx) {
    writeOut(entry);
    entry.ctx = ctx;
  }
  if (!entry) {
    entry = { ctx, write, runs: [], timer: null };
    _pending.set(key, entry);
  }
  entry.write = write;
  const last = entry.runs[entry.runs.length - 1];
  if (
    last &&
    last.subThreadId === subThreadId &&
    last.workerId === workerId &&
    last.segType === segType
  ) {
    last.text += chunk;
  } else {
    entry.runs.push({ subThreadId, workerId, segType, text: chunk });
  }
  if (entry.timer === null) {
    entry.timer = setTimeout(
      () => flushSubagentText(key),
      streamFlushDelay(ctx, STREAM_SUBAGENT_TEXT_FLUSH_MS, subThreadId),
    );
  }
}

/** 主对话流分发里的 worker_token / worker_thinking：解析帧后进缓冲。 */
export function bufferSubagentFrame(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  segType: SubagentTextSegType,
  write: SubagentTextWriter,
) {
  const workerId = (typeof evt.worker_id === "string" && evt.worker_id) || "";
  const content = (typeof evt.content === "string" && evt.content) || "";
  if (!workerId || !content) return;
  const subThreadId = subagentFrameThreadId(evt, workerId);
  bufferSubagentText(ctx, subThreadId, workerId, segType, content, write);
}

/** 立即把某父对话缓冲的子代理增量写入 store（无缓冲则为空操作，幂等）。 */
export function flushSubagentText(threadId: string) {
  const entry = _pending.get(threadId);
  if (!entry) return;
  writeOut(entry);
  _pending.delete(threadId);
}
