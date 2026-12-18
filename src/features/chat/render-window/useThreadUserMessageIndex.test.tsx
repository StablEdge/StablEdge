import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { CMD } from "../../../platform/commands";
import { useThreadUserMessageIndex } from "./useThreadUserMessageIndex";
import type { QuestionSourceInfo } from "../question-nav/questionSource";
import { SUBAGENT_WAKE_MARKER } from "../../background-subagents/subagentWakeText";

const WAKE = `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### researcher「盘点」· 完成 · 用时 1:00\nworker_id: w-7\n\n结论正文`;

const { invokeCmd, loadedSources } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  loadedSources: {
    current: new Map<string, QuestionSourceInfo>() as ReadonlyMap<string, QuestionSourceInfo>,
  },
}));

vi.mock("../question-nav/useLoadedQuestionSources", () => ({
  useLoadedQuestionSources: () => loadedSources.current,
}));

vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../../platform/log", () => ({
  logger: { warn: vi.fn() },
}));

describe("useThreadUserMessageIndex", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    loadedSources.current = new Map();
  });

  it("A→B→A 复用在途索引，不能把 B 的结果短暂渲染到 A", async () => {
    let finish!: (value: unknown[]) => void;
    invokeCmd
      .mockReturnValueOnce(
        new Promise<unknown[]>((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce([{ id: "b", turnId: "ub", seqNo: 1, content: "B" }]);
    const { result, rerender } = renderHook(
      (id: string) => useThreadUserMessageIndex(id, true, []),
      { initialProps: "A" },
    );
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(1));
    rerender("B");
    await waitFor(() => expect(result.current[0]?.turnId).toBe("ub"));
    rerender("A");
    expect(result.current).toEqual([]);
    await Promise.resolve();
    finish([{ id: "a", turnId: "ua", seqNo: 1, content: "A" }]);
    await waitFor(() => expect(result.current[0]?.segmentId).toBe("a"));
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("Host 索引没有 origin 时，按已加载段认出来信轮，其余问题不带来源", async () => {
    invokeCmd.mockResolvedValue([
      { id: "s1", turnId: "u1", seqNo: 1, createdAt: 1, content: "first" },
      { id: "s2", turnId: "u2", seqNo: 2, createdAt: 2, content: "UB 会话：部署完成" },
    ]);
    loadedSources.current = new Map([
      ["u2", { source: "peer", peerFromThreadId: "t-ub", peerFromTitle: "UB", sourceAt: 5 }],
    ]);

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, []));

    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(result.current.map((question) => question.source)).toEqual([undefined, "peer"]);
    expect(result.current[1]).toMatchObject({ peerFromThreadId: "t-ub", sourceAt: 5 });
    expect(result.current[0]).not.toHaveProperty("sourceAt");
  });

  it("Host origin 优先于已加载段，缺的字段再由后者补齐", async () => {
    invokeCmd.mockResolvedValue([
      {
        id: "s1",
        turnId: "u1",
        seqNo: 1,
        createdAt: 9,
        content: "【消息互通】收到",
        origin: { source: "peer", peerFromThreadId: "t-host", peerFromTitle: null },
      },
    ]);
    loadedSources.current = new Map([
      ["u1", { source: "peer", peerFromThreadId: "t-local", peerFromTitle: "本地标题" }],
    ]);

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, []));

    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({
      source: "peer",
      peerFromThreadId: "t-host",
      peerFromTitle: "本地标题",
      sourceAt: 9,
      content: "收到",
    });
  });

  it("旧 Host 且段未加载时，子代理结论按正文送达标记认出，摘要取结论正文", async () => {
    invokeCmd.mockResolvedValue([
      { id: "s1", turnId: "u1", seqNo: 1, createdAt: 1, content: WAKE },
    ]);

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, []));

    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({
      source: "subagent",
      workerId: "w-7",
      workerName: "researcher",
      workerTitle: "盘点",
      content: "结论正文",
    });
  });

  it("本地刚发出的子代理唤醒轮按 systemOrigin 与正文认出", async () => {
    invokeCmd.mockResolvedValue([]);
    const liveTurns = [
      { turnId: "u1", role: "user", userText: WAKE, systemOrigin: "subagent_results" },
    ] as RenderTurn[];

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, liveTurns));

    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({ source: "subagent", workerId: "w-7" });
  });

  it("从独立 Host 投影读取全部用户气泡并合并尚未持久化的本地气泡", async () => {
    invokeCmd.mockResolvedValue([
      { id: "s1", turnId: "u1", seqNo: 1, createdAt: 1, content: "first" },
      { id: "s2", turnId: "u2", seqNo: 20, createdAt: 2, content: "second" },
    ]);
    const liveTurns = [
      { turnId: "u2", role: "user", userText: "second updated" },
      { turnId: "u3", role: "user", userText: "local" },
    ] as RenderTurn[];

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, liveTurns));

    await waitFor(() => expect(result.current).toHaveLength(3));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_USER_MESSAGES_LIST, {
      threadId: "thread-1",
    });
    expect(result.current).toEqual([
      { turnId: "u1", segmentId: "s1", seqNo: 1, content: "first" },
      { turnId: "u2", segmentId: "s2", seqNo: 20, content: "second updated" },
      { turnId: "u3", content: "local" },
    ]);
  });

  it("带上每条问题的回复模型，本地刚发出的轮次以本地回复为准", async () => {
    invokeCmd.mockResolvedValue([
      { id: "s1", turnId: "u1", seqNo: 1, createdAt: 1, content: "first", modelKey: "gpt" },
      { id: "s2", turnId: "u2", seqNo: 3, createdAt: 2, content: "second", modelKey: null },
    ]);
    const liveTurns = [
      { turnId: "u2", role: "user", userText: "second" },
      { turnId: "a2", role: "assistant", modelKey: "claude" },
    ] as RenderTurn[];

    const { result } = renderHook(() => useThreadUserMessageIndex("thread-1", true, liveTurns));

    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(result.current.map((question) => question.modelKey)).toEqual(["gpt", "claude"]);
  });

  it("流式输出时本地轮次换新数组、问题没变：返回同一个数组引用", async () => {
    invokeCmd.mockResolvedValue([
      { id: "s1", turnId: "u1", seqNo: 1, createdAt: 1, content: WAKE },
      { id: "s2", turnId: "u2", seqNo: 3, createdAt: 2, content: "second" },
    ]);
    const turnsWith = (text: string) =>
      [
        { turnId: "u2", role: "user", userText: "second" },
        { turnId: "a2", role: "assistant", modelKey: "claude", userText: text },
      ] as RenderTurn[];
    let liveTurns = turnsWith("a");
    const { result, rerender } = renderHook(() =>
      useThreadUserMessageIndex("thread-1", true, liveTurns),
    );
    await waitFor(() => expect(result.current).toHaveLength(2));
    const first = result.current;
    liveTurns = turnsWith("ab");
    rerender();
    expect(result.current).toBe(first);
    liveTurns = [
      ...turnsWith("abc"),
      { turnId: "u3", role: "user", userText: "third" },
    ] as RenderTurn[];
    rerender();
    expect(result.current).not.toBe(first);
    expect(result.current[0]).toBe(first[0]);
    expect(result.current.map((question) => question.content)).toEqual([
      "结论正文",
      "second",
      "third",
    ]);
  });
});
