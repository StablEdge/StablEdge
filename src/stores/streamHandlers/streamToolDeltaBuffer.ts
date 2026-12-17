/**
 * 工具入参增量（`tool_delta`）合帧。
 *
 * 文本 token 早就走了 `streamTextBuffer`，但 `tool_delta` 一直是逐帧直写 store。
 * 一段长文件内容 / 大 JSON 参数流出时每秒上百帧，每帧都是一次全量 `segments`
 * 重建 + 整列表重渲染。更糟的是它会顶爆 React 的嵌套更新计数器：每次 Sync commit
 * 结束时若还挂着 passive effect 产生的 Default lane 更新，计数 +1；宿主 IPC 连续
 * 投递帧时 Scheduler 任务被饿着、计数不清零，51 帧后**下一个**写 store 的人被
 * 抛 `Maximum update depth exceeded`——抛到的是 `usage` / `tool_start` 这类一次性
 * 事件时，那一帧就直接丢了（实测：用量环卡旧值、tool_start 配对缺失）。
 *
 * 这里把每个 thread 的脏 call 攒进一个时间窗，到点或被冲刷时一次性写入。
 *
 * **顺序保证**：任何非 `tool_delta` 事件在处理前必须先 `flushToolDelta`，否则
 * 其后新建的 segment 会排在工具段前面。本地增量状态（`local.toolDeltaStates`）
 * 仍然逐帧同步更新，只有写 store 被推迟。
 */
import { streamFlushDelay, writeForStream } from "./streamFlushWindow";
import type { StreamContext, StreamLocalState } from "./streamSegments";

/** 合帧窗口（ms），与文本一致；看不见的对话用更宽的窗口（见 streamFlushWindow）。 */
export const STREAM_TOOL_DELTA_FLUSH_MS = 50;

interface PendingToolDelta {
  ctx: StreamContext;
  local: StreamLocalState;
  /** callId → 写 store 的回调（由 `streamTool` 提供，避免模块互相引用）。 */
  writers: Map<string, () => void>;
  timer: ReturnType<typeof setTimeout> | null;
  afterWrite: ((ctx: StreamContext) => void) | null;
}

const _pending = new Map<string, PendingToolDelta>();

function writeOut(entry: PendingToolDelta) {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const writers = entry.writers;
  entry.writers = new Map();
  if (writers.size === 0) return;
  const { ctx, afterWrite } = entry;
  // 定时写出不经过分发入口：看不见的对话在这里自己进暂缓区间（见 chatNotifyHold）。
  writeForStream(ctx, () => {
    for (const write of writers.values()) write();
    afterWrite?.(ctx);
  });
}

/**
 * 登记一个待写入的工具段。同一 call 在窗口内多次登记只保留最后一次写回调
 * （回调读的是 `local.toolDeltaStates` 里的最新累计值）。
 */
export function bufferToolDeltaWrite(
  ctx: StreamContext,
  local: StreamLocalState,
  callId: string,
  write: () => void,
  afterWrite: ((ctx: StreamContext) => void) | null = null,
) {
  const key = ctx.threadId;
  const entry = _pending.get(key);
  if (entry) {
    // 同一 thread 换了 assistant turn / 换了监听实例：先把旧的写完。
    if (entry.ctx.assistantTurnId !== ctx.assistantTurnId || entry.local !== local) {
      writeOut(entry);
      entry.ctx = ctx;
      entry.local = local;
    }
    entry.afterWrite = afterWrite;
    entry.writers.set(callId, write);
    if (entry.timer === null) {
      entry.timer = setTimeout(
        () => flushToolDelta(key),
        streamFlushDelay(ctx, STREAM_TOOL_DELTA_FLUSH_MS),
      );
    }
    return;
  }
  const created: PendingToolDelta = {
    ctx,
    local,
    writers: new Map([[callId, write]]),
    timer: null,
    afterWrite,
  };
  created.timer = setTimeout(
    () => flushToolDelta(key),
    streamFlushDelay(ctx, STREAM_TOOL_DELTA_FLUSH_MS),
  );
  _pending.set(key, created);
}

/** 立即把某 thread 缓冲的工具段写入 store（无缓冲则为空操作，幂等）。 */
export function flushToolDelta(threadId: string) {
  const entry = _pending.get(threadId);
  if (!entry) return;
  writeOut(entry);
  _pending.delete(threadId);
}
