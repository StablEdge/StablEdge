/**
 * 问题来源的增量收集（0.4.5 止血 c）：
 * - 流式追加助手段 / 改写助手段不重新解析、返回同一引用；
 * - 新用户段只解析这一段；被替换的段按新内容重新解析；
 * - 与原全量算法 `collectQuestionSources` 结果逐项一致。
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { SUBAGENT_WAKE_MARKER } from "../../background-subagents/subagentWakeText";

const hoisted = vi.hoisted(() => ({
  /** 用户段被真正解析的次数（`sourceFromSegment` 对每个用户段调用一次 `isPeerUserSegment`）。 */
  parses: { count: 0 },
  chat: {
    state: { segmentsByThread: {} as Record<string, ChatSegment[]>, renderPagesByThread: {} },
  },
}));

vi.mock("./peerQuestions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./peerQuestions")>();
  return {
    ...actual,
    isPeerUserSegment: (segment: ChatSegment) => {
      hoisted.parses.count += 1;
      return actual.isPeerUserSegment(segment);
    },
  };
});
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: (selector: (state: typeof hoisted.chat.state) => unknown) =>
    selector(hoisted.chat.state),
}));

import { collectQuestionSources } from "./questionSource";
import { collectQuestionSourcesCached } from "./questionSourceCache";
import { useLoadedQuestionSources } from "./useLoadedQuestionSources";

const THREAD = "t1";
const WAKE = `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### operator「改样式」· 完成 · 用时 0:30\nworker_id: w-1\n\n改好了`;
const LETTER = {
  id: "m1",
  chain_id: "c1",
  from_thread_id: "t-ub",
  from_title: "UB",
  from_workspace_uuid: null,
  to_thread_id: THREAD,
  in_reply_to: null,
  hop: 1,
  body: "部署完成",
  created_at_ms: 42,
};

let seq = 0;

function segment(
  turnId: string,
  segType: ChatSegment["segType"],
  content: string,
  metadata?: Record<string, unknown>,
): ChatSegment {
  seq += 1;
  return {
    id: `seg-${seq}`,
    threadId: THREAD,
    turnId,
    seqNo: seq,
    createdAt: seq,
    role: segType === "user" ? "user" : "assistant",
    segType,
    content,
    ...(metadata ? { metadata } : {}),
  };
}

const user = (turnId: string, content: string, metadata?: Record<string, unknown>) =>
  segment(turnId, "user", content, metadata);
const assistant = (turnId: string, content: string) => segment(turnId, "assistant_final", content);

function entries(map: ReadonlyMap<string, unknown>): Array<[string, unknown]> {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function baseThread(): ChatSegment[] {
  return [
    user("u1", "普通问题"),
    assistant("u1", "回答"),
    user("u2", "来信", { peerMessages: [LETTER] }),
    assistant("u2", "收到"),
    user("u3", WAKE, { systemOrigin: "subagent_results" }),
    assistant("u3", "继续"),
  ];
}

beforeEach(() => {
  seq = 0;
  hoisted.parses.count = 0;
  hoisted.chat.state = { segmentsByThread: {}, renderPagesByThread: {} };
});

describe("collectQuestionSourcesCached", () => {
  it("与原全量算法结果一致（含多列表、同轮取第一段、undefined 列表）", () => {
    const canonical = baseThread();
    const paged = [user("u2", WAKE), user("u9", WAKE), ...canonical.slice(0, 2)];
    const cached = collectQuestionSourcesCached([canonical, paged, undefined], null);
    expect(entries(cached)).toEqual(entries(collectQuestionSources(canonical, paged, undefined)));
    expect([...cached.keys()].sort()).toEqual(["u2", "u3", "u9"]);
  });

  it("追加助手段 / 流式改写助手段：不重新解析，返回同一引用", () => {
    let list = baseThread();
    const first = collectQuestionSourcesCached([list], null);
    const parsed = hoisted.parses.count;
    for (let i = 0; i < 10; i += 1) {
      list = [...list.slice(0, -1), assistant("u3", `继续${"…".repeat(i)}`)];
      expect(collectQuestionSourcesCached([list], first)).toBe(first);
    }
    list = [...list, assistant("u3", "又一段")];
    expect(collectQuestionSourcesCached([list], first)).toBe(first);
    expect(hoisted.parses.count).toBe(parsed);
  });

  it("新用户段只解析这一段；带来源时结果换新引用", () => {
    const list = baseThread();
    const first = collectQuestionSourcesCached([list], null);
    const parsed = hoisted.parses.count;
    const plain = [...list, user("u4", "又一个普通问题")];
    expect(collectQuestionSourcesCached([plain], first)).toBe(first);
    expect(hoisted.parses.count).toBe(parsed + 1);
    const withPeer = [...plain, user("u5", "来信", { peerMessages: [LETTER] })];
    const next = collectQuestionSourcesCached([withPeer], first);
    expect(next).not.toBe(first);
    expect(next.get("u5")?.source).toBe("peer");
    expect(hoisted.parses.count).toBe(parsed + 2);
  });

  it("被替换的用户段（新对象）按新内容重新解析", () => {
    const list = baseThread();
    const first = collectQuestionSourcesCached([list], null);
    const replaced = list.map((seg) =>
      seg.turnId === "u1" && seg.segType === "user" ? user("u1", WAKE) : seg,
    );
    const next = collectQuestionSourcesCached([replaced], first);
    expect(next.get("u1")?.source).toBe("subagent");
    expect(entries(next)).toEqual(entries(collectQuestionSources(replaced)));
    const back = list.map((seg) =>
      seg.turnId === "u2" && seg.segType === "user" ? user("u2", "普通") : seg,
    );
    const dropped = collectQuestionSourcesCached([back], first);
    expect(dropped.has("u2")).toBe(false);
    expect(entries(dropped)).toEqual(entries(collectQuestionSources(back)));
  });
});

describe("useLoadedQuestionSources", () => {
  it("流式增量换段数组：结果引用不变；新来源轮到达才换", () => {
    let list = baseThread();
    hoisted.chat.state = { segmentsByThread: { [THREAD]: list }, renderPagesByThread: {} };
    const { result, rerender } = renderHook(() => useLoadedQuestionSources(THREAD, true));
    const first = result.current;
    expect(first.get("u2")?.source).toBe("peer");
    for (let i = 0; i < 20; i += 1) {
      list = [...list, assistant("u3", `delta ${i}`)];
      hoisted.chat.state = { segmentsByThread: { [THREAD]: list }, renderPagesByThread: {} };
      act(() => rerender());
      expect(result.current).toBe(first);
    }
    list = [...list, user("u7", WAKE)];
    hoisted.chat.state = { segmentsByThread: { [THREAD]: list }, renderPagesByThread: {} };
    act(() => rerender());
    expect(result.current).not.toBe(first);
    expect(result.current.get("u7")?.source).toBe("subagent");
  });
});
