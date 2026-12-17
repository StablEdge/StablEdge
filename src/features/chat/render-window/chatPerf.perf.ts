/**
 * 对话性能计算基准（性能方案阶段 0）。`npm run perf:chat` 运行，不进 `npm test`。
 *
 * 只测纯计算部分（不含 React 提交、布局、绘制），在 L / XL 基准会话上模拟流式轮的
 * 合帧链路：store 写入 → 渲染投影 → 增量重建轮次。两种场景：
 * - fresh：本会话新建的对话（页无下界），投影每帧合并、排序全部段；
 * - reopened：重新打开的历史（尾页），投影每帧按页下界过滤全部段。
 * 另测落盘：整份序列化（阶段 4 之前的做法）、首次快照、流式期间每次快照 + 逐段比较；
 * 以及 S1 单段长回答的定稿块切分。结果抄入方案附录 A。
 */
import { describe, it } from "vitest";
import type { ChatSegment, RenderTurn } from "../../../entities/chat/types";
import type { ChatState, ThreadRenderPageState } from "../../../stores/chatState";
import {
  buildRenderTurns,
  buildRenderTurnsIncremental,
  createSegment,
  sortSegments,
} from "../../../stores/renderTurns";
import {
  appendAssistantSegment,
  type StreamContext,
} from "../../../stores/streamHandlers/streamSegments";
import { buildSavePayload } from "../../../stores/chatPersistence";
import { diffAgainst } from "../../../stores/chatSaveBaseline";
import { CHAT_RENDER_PAGE_SEGMENT_LIMIT } from "./constants";
import { projectRenderSegments } from "./projectSegments";
import { splitStreamingMarkdown, type StreamingMarkdownSplit } from "./streamingMarkdownBlocks";
import {
  buildBenchConversation,
  buildS1Answer,
  type BenchConversationSize,
} from "./__fixtures__/benchConversations";

type Scenario = "fresh" | "reopened";

const FLUSHES = 200;
const CHUNK = "流式增量文本，每次合帧约四十个字符左右的一段内容。".repeat(2);
const S1_CHUNK_CHARS = 300;
const encoder = new TextEncoder();

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return Number(
    sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)].toFixed(3),
  );
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
}

function renderPage(history: ChatSegment[], scenario: Scenario): ThreadRenderPageState {
  if (scenario === "fresh") {
    return {
      segments: [],
      hasMoreBefore: false,
      minSeqNo: null,
      maxSeqNo: null,
      totalCount: history.length,
      revision: 1,
      loadingEarlier: false,
    };
  }
  const tail = history.slice(-CHAT_RENDER_PAGE_SEGMENT_LIMIT);
  return {
    segments: tail,
    hasMoreBefore: true,
    minSeqNo: tail[0].seqNo,
    maxSeqNo: tail[tail.length - 1].seqNo,
    totalCount: history.length,
    revision: 1,
    loadingEarlier: false,
  };
}

function streamingFlushCost(size: BenchConversationSize, scenario: Scenario) {
  const threadId = `bench-${size}`;
  const history = buildBenchConversation(size, threadId);
  const page = renderPage(history, scenario);
  const turnId = "turn-assistant-streaming";
  const state = {
    segmentsByThread: {
      [threadId]: [
        ...history,
        createSegment(threadId, turnId, history.length + 1, "assistant", "assistant_final", ""),
      ],
    },
  } as unknown as ChatState;
  const ctx = {
    threadId,
    assistantTurnId: turnId,
    get: () => state,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    scheduleSave: () => {},
  } as unknown as StreamContext;

  let previousSegments: ChatSegment[] = projectRenderSegments(
    state.segmentsByThread[threadId],
    page,
  );
  let previousTurns: RenderTurn[] = buildRenderTurns(previousSegments);
  const store: number[] = [];
  const project: number[] = [];
  const rebuild: number[] = [];
  const total: number[] = [];
  for (let i = 0; i < FLUSHES; i += 1) {
    const t0 = performance.now();
    appendAssistantSegment(ctx, "assistant_final", CHUNK, { modelIterationId: "bench:stream" });
    const t1 = performance.now();
    const segments = projectRenderSegments(state.segmentsByThread[threadId], page);
    const t2 = performance.now();
    previousTurns = buildRenderTurnsIncremental(previousSegments, previousTurns, segments);
    previousSegments = segments;
    const t3 = performance.now();
    store.push(t1 - t0);
    project.push(t2 - t1);
    rebuild.push(t3 - t2);
    total.push(t3 - t0);
  }

  const fullSerialize: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    const t = performance.now();
    JSON.stringify(sortSegments(state.segmentsByThread[threadId]));
    fullSerialize.push(performance.now() - t);
  }

  // 流式落盘：每次只有尾段变了，快照 + 与上次落盘逐段比较。
  const coldStart = performance.now();
  let saved = buildSavePayload(state.segmentsByThread[threadId]);
  const cold = performance.now() - coldStart;
  const streamingSave: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    appendAssistantSegment(ctx, "assistant_final", CHUNK, { modelIterationId: "bench:stream" });
    const t = performance.now();
    const payload = buildSavePayload(state.segmentsByThread[threadId]);
    const byId = new Map<string, ChatSegment | null>(
      saved.ids?.map((id, index) => [id, saved.segments[index]] as const),
    );
    diffAgainst(payload, { threadId, revision: 0, byId });
    streamingSave.push(performance.now() - t);
    saved = payload;
  }

  const bytes = history.reduce((sum, segment) => sum + encoder.encode(segment.content).length, 0);
  return {
    size,
    scenario,
    segments: history.length,
    renderedTurns: previousTurns.length,
    contentMB: Number((bytes / 1024 / 1024).toFixed(2)),
    "store p95": p95(store),
    "project p95": p95(project),
    "rebuild p95": p95(rebuild),
    "flush p95": p95(total),
    "full serialize p50": median(fullSerialize),
    "save cold": Number(cold.toFixed(3)),
    "save streaming p95": p95(streamingSave),
  };
}

function s1SplitCost() {
  const answer = buildS1Answer();
  const incremental: number[] = [];
  const fullRescan: number[] = [];
  let previous: StreamingMarkdownSplit | null = null;
  for (let end = S1_CHUNK_CHARS; end <= answer.length; end += S1_CHUNK_CHARS) {
    const content = answer.slice(0, end);
    let t = performance.now();
    previous = splitStreamingMarkdown(content, previous);
    incremental.push(performance.now() - t);
    t = performance.now();
    splitStreamingMarkdown(content, null);
    fullRescan.push(performance.now() - t);
  }
  const avg = (samples: number[]) =>
    Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(4));
  return {
    answerKB: Math.round(encoder.encode(answer).length / 1024),
    frames: incremental.length,
    frozenBlocks: previous?.frozen.length ?? 0,
    liveChars: previous?.live.length ?? 0,
    "head avg (incremental)": avg(incremental.slice(0, 20)),
    "tail avg (incremental)": avg(incremental.slice(-20)),
    "tail avg (full rescan)": avg(fullRescan.slice(-20)),
  };
}

describe("chat perf baseline", () => {
  it("prints computation costs", () => {
    // 预热 JIT，首轮数据不计。
    streamingFlushCost("L", "fresh");
    const rows = (["L", "XL"] as const).flatMap((size) => [
      streamingFlushCost(size, "fresh"),
      streamingFlushCost(size, "reopened"),
    ]);
    console.log("\n[chat-perf] streaming flush computation (ms)");
    console.table(rows);
    console.log("[chat-perf] S1 streaming markdown split (ms/frame)");
    console.table([s1SplitCost()]);
  });
});
