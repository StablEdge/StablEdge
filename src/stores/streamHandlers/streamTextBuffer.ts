/**
 * 流式文本合帧（`token` / `thinking`）。
 *
 * 逐帧直接 `set()` 的代价不是一次数组拷贝：`ChatThreadView` 的
 * `buildRenderTurns(segments)` 以 `segments` 引用为依赖，每帧都要把整个会话的
 * segment 重排重建，再带动整条消息列表重渲染（XMarkdown 还会重解析全文）。
 * 会话越长、输出越长，单帧成本越高——主线程被占满后连 Stop 按钮的点击都排不
 * 进事件循环。这里把文本增量按 thread 攒进一个时间窗，一次性 append。
 *
 * **顺序保证**：任何非文本事件（工具、审批、done…）在被处理前必须先
 * `flushStreamText`，否则缓冲里的文本会落到后来的 segment 之后，出现错序或并进
 * 错误的段。turn 切换（同一 thread 上重新发起）同样先冲刷，保证文本归属原 turn。
 */
import { scheduleStreamingSave } from "../chatPersistence";
import { streamFlushDelay, writeForStream } from "./streamFlushWindow";
import { appendAssistantSegment, type StreamContext } from "./streamSegments";

/**
 * 合帧窗口（ms）。~20 帧/秒对文本流足够顺滑（XMarkdown 自身还有打字动画），
 * 而每帧的真实成本是全量重算 + 整列表重渲染。只用于正在屏幕上的对话，
 * 看不见的对话用更宽的窗口（见 streamFlushWindow）。
 */
export const STREAM_TEXT_FLUSH_MS = 50;

type TextSegType = "assistant_final" | "thinking";

/**
 * 同类型、同迭代的连续增量合并成一段；任一项切换时另起一段，保持写入顺序。
 * 迭代必须分开：`token_retract` 按 model_iteration_id 整段撤回。
 */
interface TextRun {
  segType: TextSegType;
  text: string;
  modelIterationId?: string;
}

interface PendingText {
  ctx: StreamContext;
  runs: TextRun[];
  timer: ReturnType<typeof setTimeout> | null;
}

const _pending = new Map<string, PendingText>();

function writeOut(entry: PendingText) {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const runs = entry.runs;
  entry.runs = [];
  if (!runs.length) return;
  const { ctx } = entry;
  // 定时写出不经过分发入口：看不见的对话在这里自己进暂缓区间（见 chatNotifyHold）。
  writeForStream(ctx, () => {
    for (const run of runs) {
      appendAssistantSegment(
        ctx,
        run.segType,
        run.text,
        run.modelIterationId ? { modelIterationId: run.modelIterationId } : {},
      );
    }
  });
  // 逐帧分发时的落盘由 `handleStreamEvent` 负责；文本走合帧后改由这里触发，
  // 节流窗口内的内容仍会在下一次保存时落库。
  scheduleStreamingSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
}

/** 缓冲一段文本增量；到窗口期或被冲刷时才真正写 store。 */
export function bufferStreamText(
  ctx: StreamContext,
  segType: TextSegType,
  chunk: string,
  modelIterationId?: string,
) {
  if (!chunk) return;
  const key = ctx.threadId;
  const entry = _pending.get(key);
  if (entry) {
    // 同一 thread 换了 assistant turn：先把旧 turn 的文本写完再开始攒新的。
    if (entry.ctx.assistantTurnId !== ctx.assistantTurnId) {
      writeOut(entry);
      entry.ctx = ctx;
    }
    const last = entry.runs[entry.runs.length - 1];
    if (last && last.segType === segType && last.modelIterationId === modelIterationId) {
      last.text += chunk;
    } else {
      entry.runs.push({ segType, text: chunk, modelIterationId });
    }
    if (entry.timer === null) {
      entry.timer = setTimeout(
        () => flushStreamText(key),
        streamFlushDelay(ctx, STREAM_TEXT_FLUSH_MS),
      );
    }
    return;
  }
  const created: PendingText = {
    ctx,
    runs: [{ segType, text: chunk, modelIterationId }],
    timer: null,
  };
  created.timer = setTimeout(
    () => flushStreamText(key),
    streamFlushDelay(ctx, STREAM_TEXT_FLUSH_MS),
  );
  _pending.set(key, created);
}

/** 立即把某 thread 缓冲的文本写入 store（无缓冲则为空操作，幂等）。 */
export function flushStreamText(threadId: string) {
  const entry = _pending.get(threadId);
  if (!entry) return;
  writeOut(entry);
  _pending.delete(threadId);
}
