/**
 * 完整水合后的增量写盘基线（S2）与释放时清基线（S1）。
 *
 * 宿主用一个按 id 存段的内存库模拟：PATCH 按 upserts / removedIds 改行并推进 revision，SAVE 整份替换，
 * revision 不符时拒绝。每次保存后把库「整份读回」，与内存段逐段比对：不丢段、不重段、顺序不乱。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { installAccountScopeToken } from "../../platform/accountScope";
import { useChatStore } from "../chatStore";
import { readFixtureChunk } from "../threadChunkFixture";
import { createSegment } from "../renderTurns";
import { isThreadHydrated, markThreadHydrated, resetThreadHydration } from "../chatHydrationGate";
import { flushThreadSave, resetChatPersistenceForTest, saveThreadNow } from "../chatPersistence";
import { hasThreadSaveBaselineForTest } from "../chatSaveBaseline";
import { TOOL_CALL_CANCELLED_META } from "../../features/chat/tool-output/cancelledHints";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(() => Promise.resolve()) },
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(() => Promise.resolve(null)),
  SidecarNotReadyError: class extends Error {},
}));

const TID = "baseline-thread";
const START_REVISION = 7;
const TAIL_PAGE_SIZE = 2;
const SAVE_RETRY_WAIT_MS = 4000;

interface PatchArgs {
  upsertsJson: string;
  removedIds: string[];
  expectedRevision: number;
}
interface SaveArgs {
  data: string;
  expectedRevision: number | null;
}

const db = { revision: START_REVISION, rows: new Map<string, string>() };
const hooks = {
  onLoad: null as (() => void) | null,
  refusePatch: false,
  legacyRaw: null as string | null,
};

const bySeq = (left: ChatSegment, right: ChatSegment) => left.seqNo - right.seqNo;
const seg = (seqNo: number, content = `m${seqNo}`) =>
  createSegment(TID, `turn-${seqNo}`, seqNo, "user", "user", content);
const history = (count: number) => Array.from({ length: count }, (_, index) => seg(index + 1));

function seedDb(segments: ChatSegment[], revision = START_REVISION): void {
  db.revision = revision;
  db.rows = new Map(segments.map((segment) => [segment.id, JSON.stringify(segment)]));
}

function readBack(): ChatSegment[] {
  return [...db.rows.values()].map((json) => JSON.parse(json) as ChatSegment).sort(bySeq);
}

function tailPage() {
  if (hooks.legacyRaw !== null) {
    return {
      segmentsJson: hooks.legacyRaw,
      hasMore: false,
      minSeqNo: 0,
      maxSeqNo: 0,
      totalCount: 2,
      revision: db.revision,
    };
  }
  const all = readBack();
  const tail = all.slice(-TAIL_PAGE_SIZE);
  return {
    segmentsJson: JSON.stringify(tail),
    hasMore: all.length > tail.length,
    minSeqNo: tail[0]?.seqNo ?? null,
    maxSeqNo: tail.at(-1)?.seqNo ?? null,
    totalCount: all.length,
    revision: db.revision,
  };
}

function applyPatch({ upsertsJson, removedIds, expectedRevision }: PatchArgs): number {
  if (hooks.refusePatch) throw new Error("THREAD_MESSAGES_PATCH_UNSUPPORTED");
  if (expectedRevision !== db.revision) throw new Error("THREAD_MESSAGES_REVISION_CONFLICT");
  for (const segment of JSON.parse(upsertsJson) as ChatSegment[]) {
    db.rows.set(segment.id, JSON.stringify(segment));
  }
  for (const id of removedIds) db.rows.delete(id);
  db.revision += 1;
  return db.revision;
}

function applySave({ data, expectedRevision }: SaveArgs): number {
  if (expectedRevision !== null && expectedRevision !== db.revision) {
    throw new Error("THREAD_MESSAGES_REVISION_CONFLICT");
  }
  hooks.legacyRaw = null;
  seedDb(JSON.parse(data) as ChatSegment[], db.revision + 1);
  return db.revision;
}

function mockHost(): void {
  invokeCmdMock.mockImplementation(async (command: string, args?: unknown) => {
    if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) return tailPage();
    if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
      const raw = hooks.legacyRaw ?? JSON.stringify(readBack());
      return readFixtureChunk(raw, db.revision, args, hooks);
    }
    if (command === CMD.THREAD_MESSAGES_PATCH) return applyPatch(args as PatchArgs);
    if (command === CMD.THREAD_MESSAGES_SAVE) return applySave(args as SaveArgs);
    if (command === CMD.AGENT_OUTPUT_LIST) return [];
    return undefined;
  });
}

const callsOf = <T>(command: string): T[] =>
  invokeCmdMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args as T);
const patchCalls = () => callsOf<PatchArgs>(CMD.THREAD_MESSAGES_PATCH);
const saveCalls = () => callsOf<SaveArgs>(CMD.THREAD_MESSAGES_SAVE);
const upsertIds = (patch: PatchArgs) =>
  (JSON.parse(patch.upsertsJson) as ChatSegment[]).map((segment) => segment.id);
const memory = () => useChatStore.getState().segmentsByThread[TID] ?? [];

/** 库整份读回与预期逐段一致：同样的段、同样的顺序、没有重复 id。 */
function expectReadBack(expected: ChatSegment[]): void {
  const stored = readBack();
  expect(stored.map((segment) => segment.id)).toEqual([...expected].sort(bySeq).map((s) => s.id));
  expect(new Set(stored.map((segment) => segment.id)).size).toBe(stored.length);
  expect(stored).toEqual([...expected].sort(bySeq));
}

async function hydrate(): Promise<ChatSegment[]> {
  await useChatStore.getState().ensureThreadHydrated(TID);
  expect(isThreadHydrated(TID)).toBe(true);
  return memory();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetThreadHydration();
  resetChatPersistenceForTest();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p_test",
    generation: 1,
  });
  hooks.onLoad = null;
  hooks.refusePatch = false;
  hooks.legacyRaw = null;
  seedDb(history(6));
  mockHost();
  useChatStore.setState({
    threads: [{ id: TID, title: "Long", createdAt: 1, updatedAt: 1, msgCount: 6 }],
    segmentsByThread: {},
    renderPagesByThread: {},
    hydratedRevisionByThread: {},
    messageLoadStatusByThread: {},
    streamingByThread: {},
    subagentTabs: {},
    stagedModeByThread: {},
    pendingModeBoundaryByThread: {},
    modeTransitioningByThread: {},
    _loaded: true,
  });
});

describe("完整水合后预置增量基线", () => {
  it("水合后第一次保存只发新增段，不走完整保存", async () => {
    const next = [...(await hydrate()), seg(7)];
    await flushThreadSave(TID, next);

    expect(saveCalls()).toHaveLength(0);
    expect(patchCalls()).toHaveLength(1);
    expect(patchCalls()[0]).toMatchObject({ expectedRevision: START_REVISION, removedIds: [] });
    expect(upsertIds(patchCalls()[0])).toEqual([seg(7).id]);
    expectReadBack(next);
  });

  it("连续追加、修改、删除的增量保存，按 patch 读回与内存逐段一致", async () => {
    seedDb(history(10));
    let current = await hydrate();

    current = [...current, seg(11), seg(12)];
    await flushThreadSave(TID, current);
    expectReadBack(current);

    current = current.map((s) => (s.seqNo === 3 ? { ...s, content: "m3-edited" } : s));
    current = [...current, seg(13)];
    await flushThreadSave(TID, current);
    expectReadBack(current);

    current = current
      .filter((s) => s.seqNo !== 1 && s.seqNo !== 5)
      .map((s) => (s.seqNo === 11 ? { ...s, content: "m11-edited" } : s));
    await flushThreadSave(TID, current);
    expectReadBack(current);

    expect(saveCalls()).toHaveLength(0);
    const patches = patchCalls();
    expect(patches.map((patch) => patch.expectedRevision)).toEqual([
      START_REVISION,
      START_REVISION + 1,
      START_REVISION + 2,
    ]);
    expect(patches.map(upsertIds)).toEqual([
      [seg(11).id, seg(12).id],
      [seg(3).id, seg(13).id],
      [seg(11).id],
    ]);
    expect(patches.map((patch) => patch.removedIds)).toEqual([[], [], [seg(1).id, seg(5).id]]);
  });

  it("读出时被补收尾改写的段不当作已落盘，第一次增量里重发", async () => {
    const call = createSegment(TID, "a-2", 2, "assistant", "tool_call", "{}", {
      toolCallId: "c1",
      toolName: "read",
    });
    const answer = createSegment(TID, "a-4", 4, "assistant", "assistant_final", "done");
    seedDb([seg(1), call, seg(3), answer]);
    const current = await hydrate();
    expect(current[1].metadata?.[TOOL_CALL_CANCELLED_META]).toBe(true);

    await flushThreadSave(TID, current);

    expect(saveCalls()).toHaveLength(0);
    expect(patchCalls().map(upsertIds)).toEqual([[call.id]]);
    expectReadBack(current);
  });

  it("水合期间流式写进来的段并回内存，补存的增量只发这些段", async () => {
    const live = createSegment(TID, "turn-7", 7, "assistant", "assistant_final", "streaming");
    hooks.onLoad = () => useChatStore.setState({ segmentsByThread: { [TID]: [live] } });
    const current = await hydrate();
    expect(current.map((s) => s.id)).toEqual([...history(6), live].map((s) => s.id));

    await vi.waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(upsertIds(patchCalls()[0])).toEqual([live.id]);
    expectReadBack(current);

    const grown = current.map((s) => (s.id === live.id ? { ...s, content: "streaming more" } : s));
    await flushThreadSave(TID, grown);
    expect(patchCalls().map(upsertIds)).toEqual([[live.id], [live.id]]);
    expect(saveCalls()).toHaveLength(0);
    expectReadBack(grown);
  });

  it("读库期间 revision 变化时重读，基线与 revision 都取第二次读出的结果", async () => {
    hooks.onLoad = () => {
      db.rows.set(seg(7).id, JSON.stringify(seg(7, "external")));
      db.revision += 1;
    };
    const current = await hydrate();
    const chunks = callsOf<{ afterOrd: number | null }>(CMD.THREAD_MESSAGES_LOAD_CHUNK);
    expect(chunks.map((c) => c.afterOrd)).toEqual([null, 0, null]);
    expect(callsOf(CMD.THREAD_MESSAGES_LOAD)).toHaveLength(0);
    expect(current.at(-1)?.content).toBe("external");

    const next = [...current, seg(8)];
    await flushThreadSave(TID, next);

    expect(saveCalls()).toHaveLength(0);
    expect(patchCalls()[0]).toMatchObject({ expectedRevision: START_REVISION + 1 });
    expect(upsertIds(patchCalls()[0])).toEqual([seg(8).id]);
    expectReadBack(next);
  });
});

describe("基线与库不一致时退回完整保存", () => {
  it("门禁记录的 revision 已不是基线的 revision：不发增量，直接完整保存", async () => {
    const current = await hydrate();
    db.revision = START_REVISION + 2;
    markThreadHydrated(TID, db.revision);

    const next = [...current, seg(7)];
    await flushThreadSave(TID, next);

    expect(patchCalls()).toHaveLength(0);
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0].expectedRevision).toBe(START_REVISION + 2);
    expectReadBack(next);
  });

  it("库被别处写过（revision 冲突）：增量被拒，回退的完整保存也被拒，库内容不被旧基线改写", async () => {
    const current = await hydrate();
    const external = [...current, seg(7, "external")];
    seedDb(external, START_REVISION + 1);

    saveThreadNow(TID, [...current, seg(8)]);

    await vi.waitFor(() => expect(isThreadHydrated(TID)).toBe(false), {
      timeout: SAVE_RETRY_WAIT_MS,
    });
    expect(patchCalls()).toHaveLength(1);
    expect(saveCalls().length).toBeGreaterThan(0);
    expectReadBack(external);
  });

  it("增量被宿主拒绝时退回完整保存，之后按新基线继续走增量", async () => {
    const current = await hydrate();
    hooks.refusePatch = true;
    const next = current.map((s) => (s.seqNo === 2 ? { ...s, content: "m2-edited" } : s));
    await flushThreadSave(TID, next);

    expect(patchCalls()).toHaveLength(1);
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0].expectedRevision).toBe(START_REVISION);
    expectReadBack(next);

    hooks.refusePatch = false;
    const after = [...next, seg(7)];
    await flushThreadSave(TID, after);
    expect(patchCalls()[1]).toMatchObject({ expectedRevision: START_REVISION + 1 });
    expect(upsertIds(patchCalls()[1])).toEqual([seg(7).id]);
    expectReadBack(after);
  });

  it("变化段超过阈值时直接完整保存", async () => {
    const current = await hydrate();
    const next = current.map((s) => (s.seqNo <= 4 ? { ...s, content: `${s.content}-edited` } : s));
    await flushThreadSave(TID, next);

    expect(patchCalls()).toHaveLength(0);
    expect(saveCalls()).toHaveLength(1);
    expectReadBack(next);
  });

  it("旧格式迁移的对话不预置基线，水合后的补存走完整保存", async () => {
    hooks.legacyRaw = JSON.stringify([
      { id: "u1", role: "user", content: "hi", timestamp: 1 },
      { id: "a1", role: "assistant", content: "done", thinkingContent: "think", timestamp: 2 },
    ]);
    const current = await hydrate();
    expect(hasThreadSaveBaselineForTest(TID)).toBe(false);

    await vi.waitFor(() => expect(saveCalls()).toHaveLength(1));
    expect(patchCalls()).toHaveLength(0);
    expectReadBack(current);
  });
});

describe("释放全量段时清掉增量基线", () => {
  it("释放全量历史后不再保留基线；再次水合重新预置，第一次保存仍走增量", async () => {
    await hydrate();
    expect(hasThreadSaveBaselineForTest(TID)).toBe(true);

    await expect(useChatStore.getState().releaseThreadHistory(TID)).resolves.toBe("released");
    expect(hasThreadSaveBaselineForTest(TID)).toBe(false);

    const next = [...(await hydrate()), seg(7)];
    expect(hasThreadSaveBaselineForTest(TID)).toBe(true);
    await flushThreadSave(TID, next);
    expect(saveCalls()).toHaveLength(0);
    expect(patchCalls()).toHaveLength(1);
    expectReadBack(next);
  });

  it("重新分页加载丢弃全量段时一并清掉基线", async () => {
    await hydrate();
    expect(hasThreadSaveBaselineForTest(TID)).toBe(true);

    await useChatStore.getState().loadMessages(TID);

    expect(useChatStore.getState().segmentsByThread[TID]).toBeUndefined();
    expect(isThreadHydrated(TID)).toBe(false);
    expect(hasThreadSaveBaselineForTest(TID)).toBe(false);
  });
});
