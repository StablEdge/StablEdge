/**
 * 压缩后的跨端回放（方案甲，非阻断式上下文压缩设计 §4.6）。
 *
 * 金样由 sidecar 测试 `python/app/api/agent/test_compact_replay.py` 用真实的压缩、附件、补发 head 与
 * payload 函数生成；sidecar 那边断言金样里的 history 装配出的前缀与本轮实际发出的逐字节一致。
 * 这里把同一份 segment 与事件交给真实 handler，断言前端重建出的 history 就是金样里那份。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, HistoryEntry } from "../entities/chat/types";
import { useBackgroundCompactStore } from "../features/background-compact/backgroundCompactStore";
import type { ChatState } from "./chatState";
import { buildHistoryFromSegments } from "./historyBuilder";
import {
  handleCompactApplied,
  handleCompactBackgroundStarted,
} from "./streamHandlers/streamBackgroundCompact";
import { handleCompact, handleCompactStarted } from "./streamHandlers/streamCompact";
import type { StreamContext } from "./streamHandlers/streamSegments";

vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve()),
}));

interface ReplayCase {
  assistant_turn_id: string;
  segments_before: ChatSegment[];
  events: { name: string; evt: Record<string, unknown> }[];
  segments_after: ChatSegment[];
  history: HistoryEntry[];
}

const GOLDEN = fileURLToPath(
  new URL("../../python/app/api/agent/testdata/compact_replay_expected.json", import.meta.url),
);
const cases = JSON.parse(readFileSync(GOLDEN, "utf-8")) as Record<string, ReplayCase>;

const HANDLERS: Record<string, (evt: Record<string, unknown>, ctx: StreamContext) => void> = {
  compact_started: handleCompactStarted,
  compact: (evt, ctx) => handleCompact(evt, ctx),
  compact_background_started: handleCompactBackgroundStarted,
  compact_applied: handleCompactApplied,
};

function replay(replayCase: ReplayCase): ChatSegment[] {
  const threadId = replayCase.segments_before[0].threadId;
  const state = {
    segmentsByThread: { [threadId]: [...replayCase.segments_before] },
    threads: [{ id: threadId, title: "t", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
  } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId,
    assistantTurnId: replayCase.assistant_turn_id,
    get: () => state,
    set: (updater) => {
      Object.assign(state, typeof updater === "function" ? updater(state) : updater);
    },
    scheduleSave: vi.fn(),
  };
  for (const { name, evt } of replayCase.events) {
    const handler = HANDLERS[name];
    expect(handler, `未知事件 ${name}`).toBeDefined();
    handler(evt, ctx);
  }
  return [...state.segmentsByThread[threadId], ...replayCase.segments_after];
}

/** JSON 往返去掉值为 undefined 的键（金样里没有这些键）。 */
function plain(history: HistoryEntry[]): unknown {
  return JSON.parse(JSON.stringify(history));
}

describe("compact replay golden", () => {
  beforeEach(() => {
    useBackgroundCompactStore.setState({ byThread: {} });
  });

  it.each(Object.keys(cases))("%s: rebuilt history equals what the sidecar sent", (name) => {
    const segments = replay(cases[name]);
    expect(plain(buildHistoryFromSegments(segments))).toEqual(cases[name].history);
  });

  it("covers both the synchronous compaction and the background splice", () => {
    expect(Object.keys(cases).sort()).toEqual(["splice", "sync"]);
  });
});
