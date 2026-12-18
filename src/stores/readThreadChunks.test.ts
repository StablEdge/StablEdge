import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";
import { readThreadChunks } from "./readThreadChunks";
import { singleChunk } from "./threadChunkFixture";
import { createSegment } from "./renderTurnsSegments";
import { settleParsedHistory } from "./loadedTurnSettle";

const host = vi.hoisted(() => ({ invoke: vi.fn(), generation: 1 }));
vi.mock("../platform/invoke", () => ({ invokeCmd: host.invoke }));
vi.mock("../platform/accountScope", () => ({
  isCurrentAccountScopeGeneration: (generation: number) => generation === host.generation,
}));
vi.mock("../features/chat/decision-card/approvalOverdue", () => ({
  isPendingApprovalOverdue: () => false,
}));

const thread = "long";
const read = () => readThreadChunks(thread, 1);
const row = createSegment(thread, "old", 2, "assistant", "assistant_final", "a", {
  id: "z",
  createdAt: 2,
});
const initial = { ...singleChunk([row], 7), nextOrd: 4, totalCount: 2 };
const last = { ...singleChunk([{ ...row, id: "a" }], 7), totalCount: null };

beforeEach(() => {
  host.generation = 1;
  host.invoke.mockReset();
});

describe("完整历史分块读取", () => {
  it("按存储顺序收齐再稳定排序；相同 seqNo 和时间保持跨批顺序，工具结果不被误判取消", async () => {
    const call = { ...row, id: "call", segType: "tool_call", seqNo: 1, toolCallId: "c" };
    const result = { ...call, id: "result", seqNo: 3, segType: "tool_result" };
    const earlier = { ...row, id: "early", createdAt: 1 };
    const end = { ...row, id: "end", turnId: "live", seqNo: 4 };
    host.invoke
      .mockResolvedValueOnce({ ...singleChunk([end, row, call], 7), totalCount: 6, nextOrd: 14 })
      .mockResolvedValueOnce({
        ...singleChunk([{ ...row, id: "a" }, result, earlier], 7),
        totalCount: null,
      });
    const data = await read();
    if (!data) throw new Error("expected snapshot");
    expect(host.invoke.mock.calls).toEqual([
      [CMD.THREAD_MESSAGES_LOAD_CHUNK, { threadId: thread, afterOrd: null }],
      [CMD.THREAD_MESSAGES_LOAD_CHUNK, { threadId: thread, afterOrd: 14 }],
    ]);
    expect(data.revision).toBe(7);
    const history = settleParsedHistory(thread, data.rows);
    expect(history.segments.map((s) => s.id)).toEqual(["call", "early", "z", "a", "result", "end"]);
    expect(history.segments[0].metadata?.[TOOL_CALL_CANCELLED_META]).toBeUndefined();
    expect(history.segments.every(history.isVerbatim)).toBe(true);
  });

  it("空对话只读一块", async () => {
    host.invoke.mockResolvedValueOnce(singleChunk([], 0));
    await expect(read()).resolves.toEqual({ rows: [], revision: 0 });
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it("版本连变两次即拒绝，不交付拼接历史", async () => {
    host.invoke
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ ...last, revision: 8 })
      .mockResolvedValueOnce({ ...initial, revision: 8 })
      .mockResolvedValueOnce({ ...last, revision: 9 });
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_REVISION_CHANGED");
    expect(host.invoke.mock.calls.map(([, args]) => args.afterOrd)).toEqual([null, 4, null, 4]);
  });

  it("收块期间换号：不解析旧号返回的数据，不再续读", async () => {
    host.invoke.mockImplementationOnce(async () => {
      host.generation += 1;
      return { ...initial, segmentsJson: "not JSON" };
    });
    await expect(read()).resolves.toBeNull();
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it("末块数量不符时从头重读，不保留首轮内容或游标", async () => {
    const fresh = { ...row, id: "fresh" };
    host.invoke
      .mockResolvedValueOnce({ ...initial, totalCount: 3 })
      .mockResolvedValueOnce(last)
      .mockResolvedValueOnce(singleChunk([fresh], 8));
    await expect(read()).resolves.toEqual({ rows: [fresh], revision: 8 });
    expect(host.invoke.mock.calls.map(([, args]) => args.afterOrd)).toEqual([null, 4, null]);
  });

  it.each([
    { ...initial, nextOrd: null },
    { ...initial, totalCount: 1 },
    { ...initial, totalCount: 0, nextOrd: null },
    { ...singleChunk([], 7), totalCount: 1 },
  ])("计数持续不符只重读一次 %#", async (chunk) => {
    host.invoke.mockResolvedValue(chunk);
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_INCOMPLETE");
    expect(host.invoke.mock.calls.map(([, args]) => args.afterOrd)).toEqual([null, null]);
  });

  it("版本变化和计数不符共用一次重试额度", async () => {
    host.invoke
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ ...last, revision: 8 })
      .mockResolvedValueOnce({ ...initial, nextOrd: null });
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_INCOMPLETE");
    expect(host.invoke.mock.calls.map(([, args]) => args.afterOrd)).toEqual([null, 4, null]);
  });

  it.each([
    { ...initial, totalCount: null },
    { ...initial, nextOrd: -1 },
    { ...initial, segmentsJson: "[]" },
    { ...initial, revision: -1 },
    singleChunk([null], 7),
    singleChunk([{}], 7),
    singleChunk([{ ...row, turnId: null }], 7),
    singleChunk([{ ...row, content: undefined }], 7),
  ])("数量、游标、版本或格式异常时拒绝快照 %#", async (invalid) => {
    host.invoke.mockResolvedValueOnce(invalid);
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_INCOMPLETE");
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it("续读游标必须前进", async () => {
    host.invoke
      .mockResolvedValueOnce({ ...initial, totalCount: 3 })
      .mockResolvedValueOnce({ ...last, nextOrd: 4 });
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_INCOMPLETE");
    expect(host.invoke).toHaveBeenCalledTimes(2);
  });

  it("跨块混入旧消息时不能把整条历史当作旧格式迁移", async () => {
    const legacy = { id: "m", role: "user", content: "older", timestamp: 1 };
    host.invoke.mockResolvedValueOnce(initial).mockResolvedValueOnce({
      ...last,
      segmentsJson: JSON.stringify([legacy]),
    });
    await expect(read()).rejects.toThrow("THREAD_HYDRATION_INCOMPLETE");
  });
});
