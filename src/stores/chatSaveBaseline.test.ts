/**
 * 增量基线改为「按段对象比对、不缓存 JSON」后的契约：
 * - 写进库的文本（完整保存的正文、增量的 upserts）与改前「逐段 JSON.stringify 再逗号拼接」逐字相同；
 * - 同一对象、内容相同的新对象都不算变化；未同步段、基线里没有的段必发；
 * - 基线只引用段对象，不再持有 JSON 字符串。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../entities/chat/types";
import { CMD } from "../platform/commands";
import {
  captureAccountScopeToken,
  installAccountScopeToken,
  type AccountScopeToken,
} from "../platform/accountScope";
import { createSegment, sortSegments } from "./renderTurns";
import { markThreadHydrated, resetThreadHydration } from "./chatHydrationGate";
import {
  clearSaveBaselines,
  diffAgainst,
  rememberSavedBaseline,
  savedBaselineFor,
  scopedThreadKey,
  seedThreadSaveBaseline,
  serializeSegments,
  type SavedBaseline,
} from "./chatSaveBaseline";
import { buildSavePayload, writeThreadSave } from "./chatSaveWrite";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

const TID = "baseline-identity-thread";
const REVISION = 3;
const NEXT_REVISION = REVISION + 1;

interface PatchArgs {
  upsertsJson: string;
  removedIds: string[];
  expectedRevision: number;
}
interface SaveArgs {
  data: string;
  expectedRevision: number | null;
}

/** 改前的写法：每段 JSON.stringify（按段缓存），完整保存时逗号拼接成数组文本。 */
const legacyJson = (segment: ChatSegment) => JSON.stringify(segment);
const legacyArray = (segments: readonly ChatSegment[]) => `[${segments.map(legacyJson).join(",")}]`;

function richSegment(seqNo: number): ChatSegment {
  return createSegment(
    TID,
    `turn-${seqNo}`,
    seqNo,
    seqNo % 2 ? "user" : "assistant",
    seqNo % 2 ? "user" : "assistant_final",
    `第 ${seqNo} 段：中文、emoji 🚀、引号 "q"、反斜杠 \\ 、换行\n制表\t结束`,
    { metadata: { nested: { list: [1, "二", { deep: true }], empty: "" }, skipped: undefined } },
  );
}

const history = (count: number) => Array.from({ length: count }, (_, i) => richSegment(i + 1));

function token(): AccountScopeToken {
  const captured = captureAccountScopeToken();
  if (!captured) throw new Error("account scope token missing in test");
  return captured;
}

function baselineOf(segments: ChatSegment[]): SavedBaseline {
  const key = scopedThreadKey(TID, token());
  rememberSavedBaseline(key, TID, buildSavePayload(segments), REVISION);
  const baseline = savedBaselineFor(key);
  if (!baseline) throw new Error("baseline not remembered");
  return baseline;
}

const calls = <T>(command: string): T[] =>
  invokeCmdMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args as T);

beforeEach(() => {
  vi.clearAllMocks();
  clearSaveBaselines();
  resetThreadHydration();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p_test",
    generation: 1,
  });
  invokeCmdMock.mockImplementation(async (command: string) =>
    command === CMD.THREAD_MESSAGES_PATCH || command === CMD.THREAD_MESSAGES_SAVE
      ? NEXT_REVISION
      : undefined,
  );
});

describe("写进库的文本与改前逐字相同", () => {
  it("完整保存的正文 = 改前逐段 JSON 逗号拼接（含中文、emoji、转义、嵌套 metadata）", async () => {
    const segments = history(4).reverse();
    markThreadHydrated(TID, null);

    await writeThreadSave(TID, buildSavePayload(segments), token());

    const saves = calls<SaveArgs>(CMD.THREAD_MESSAGES_SAVE);
    expect(saves).toHaveLength(1);
    expect(saves[0].data).toBe(legacyArray(sortSegments(segments)));
    expect(saves[0].data).toBe(JSON.stringify(sortSegments(segments)));
    expect(serializeSegments(sortSegments(segments))).toBe(saves[0].data);
  });

  it("增量的 upserts = 改前变化段的 JSON 逗号拼接，removedIds 列出被删的段", async () => {
    const original = history(8);
    baselineOf(original);
    markThreadHydrated(TID, REVISION);
    const edited = { ...original[2], content: "改过的第 3 段 ✅" };
    const added = richSegment(9);
    const next = [...original.slice(1, 2), edited, ...original.slice(3), added];

    await writeThreadSave(TID, buildSavePayload(next), token());

    const patches = calls<PatchArgs>(CMD.THREAD_MESSAGES_PATCH);
    expect(calls(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(0);
    expect(patches).toHaveLength(1);
    expect(patches[0].upsertsJson).toBe(legacyArray([edited, added]));
    expect(patches[0].removedIds).toEqual([original[0].id]);
    expect(patches[0].expectedRevision).toBe(REVISION);
  });

  it("写盘成功后按这次的段记基线，下一次只发新变化的段", async () => {
    const original = history(6);
    baselineOf(original);
    markThreadHydrated(TID, REVISION);
    const first = [...original, richSegment(7)];
    await writeThreadSave(TID, buildSavePayload(first), token());

    const grown = { ...first[6], content: "继续流式" };
    await writeThreadSave(TID, buildSavePayload([...original, grown]), token());

    const patches = calls<PatchArgs>(CMD.THREAD_MESSAGES_PATCH);
    expect(patches.map((patch) => patch.upsertsJson)).toEqual([
      legacyArray([first[6]]),
      legacyArray([grown]),
    ]);
  });
});

describe("按段对象比对", () => {
  it("同一对象不算变化，什么都不写", async () => {
    const segments = history(5);
    baselineOf(segments);
    markThreadHydrated(TID, REVISION);

    await writeThreadSave(TID, buildSavePayload([...segments]), token());

    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("内容相同的新对象不算变化，基线换成新对象", () => {
    const segments = history(5);
    const baseline = baselineOf(segments);
    const rebuilt = segments.map((segment) => ({ ...segment }));

    const delta = diffAgainst(buildSavePayload(rebuilt), baseline);

    expect(delta).toEqual({ upserts: [], removedIds: [] });
    rebuilt.forEach((segment) => expect(baseline.byId.get(segment.id)).toBe(segment));
  });

  it("基线里没有的段必发", () => {
    const segments = history(5);
    const baseline = baselineOf(segments);
    const added = richSegment(6);

    expect(diffAgainst(buildSavePayload([...segments, added]), baseline)).toEqual({
      upserts: [legacyJson(added)],
      removedIds: [],
    });
  });

  it("水合时被规范化改写的段记为未同步，即使内容没再变也必发", () => {
    const segments = history(4);
    seedThreadSaveBaseline(TID, segments, REVISION, (segment) => segment !== segments[1]);
    const baseline = savedBaselineFor(scopedThreadKey(TID, token()));
    if (!baseline) throw new Error("baseline not seeded");

    expect(diffAgainst(buildSavePayload(segments), baseline)).toEqual({
      upserts: [legacyJson(segments[1])],
      removedIds: [],
    });
  });

  it("变化超过一半返回 null（改发完整保存）", () => {
    const segments = history(6);
    const baseline = baselineOf(segments);
    const next = segments.map((s) => (s.seqNo <= 4 ? { ...s, content: `${s.content}!` } : s));

    expect(diffAgainst(buildSavePayload(next), baseline)).toBeNull();
  });

  it("删掉超过一半时直接返回 null", () => {
    const segments = history(6);
    const baseline = baselineOf(segments);

    expect(diffAgainst(buildSavePayload(segments.slice(4)), baseline)).toBeNull();
  });

  it("有段缺 id 或 id 重复时不能增量；完整保存正文仍与改前逐字相同", async () => {
    const segments = history(3);
    const duplicated = [...segments, { ...segments[0], seqNo: 99 }];
    baselineOf(segments);
    markThreadHydrated(TID, REVISION);

    const payload = buildSavePayload(duplicated);
    expect(payload.ids).toBeNull();
    await writeThreadSave(TID, payload, token());

    expect(calls(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(0);
    expect(calls<SaveArgs>(CMD.THREAD_MESSAGES_SAVE)[0].data).toBe(
      legacyArray(sortSegments(duplicated)),
    );
  });
});

describe("基线不再持有 JSON 字符串", () => {
  it("写盘后基线里存的是段对象本身", async () => {
    const segments = history(4);
    markThreadHydrated(TID, null);

    await writeThreadSave(TID, buildSavePayload(segments), token());

    const baseline = savedBaselineFor(scopedThreadKey(TID, token()));
    expect(baseline?.revision).toBe(NEXT_REVISION);
    segments.forEach((segment) => expect(baseline?.byId.get(segment.id)).toBe(segment));
  });

  it("落盘快照只带段引用，不预先序列化", () => {
    const segments = history(3);
    const payload = buildSavePayload(segments);

    const sorted = sortSegments(segments);
    expect(Object.keys(payload).sort()).toEqual(["ids", "segments"]);
    payload.segments.forEach((segment, index) => expect(segment).toBe(sorted[index]));
  });
});
