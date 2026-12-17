/** pptxHistoryStore：入栈 / 并步 / 上限 / 空保存 / 栈间挪动 / 重新解析时的保留与清空 / 互斥。 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  PPTX_HISTORY_DIRECTION,
  PPTX_HISTORY_ENTRY,
  PPTX_HISTORY_LIMIT,
  PPTX_HISTORY_MERGE_MS,
  clearAllPptxHistory,
  commitPptxHistoryStep,
  getPptxHistory,
  isPptxHistoryBusy,
  notePptxHistoryDirty,
  pushPptxHistory,
  pushPptxSavePoint,
  pushPptxWriteHistory,
  runPptxExclusive,
  samePptxBytes,
  syncPptxHistoryOnLoad,
  type PptxEditEntry,
} from "../history/pptxHistoryStore";
import type { PptxModel } from "../model/pptxModel";
import { deckFixture, slideFixture, textShapeFixture } from "./pptxFixtures";

const PATH = "D:/demo/deck.pptx";
const BASE = "data:application/pptx;base64,AAAA";
const SAVED = "data:application/pptx;base64,BBBB";
const BOX = { xEmu: 0, yEmu: 0, cxEmu: 1000, cyEmu: 500 };

function deck(text: string): PptxModel {
  return deckFixture([slideFixture(0, [textShapeFixture("1", BOX, text)])]);
}

function editEntry(
  before: PptxModel,
  after: PptxModel,
  extra: Partial<PptxEditEntry> = {},
): PptxEditEntry {
  return { kind: PPTX_HISTORY_ENTRY.EDIT, base: BASE, before, after, slideIndex: 0, ...extra };
}

beforeEach(() => clearAllPptxHistory());

describe("pushPptxHistory", () => {
  it("入栈并清空重做栈", () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushPptxHistory(PATH, editEntry(a, b));
    commitPptxHistoryStep(PATH, PPTX_HISTORY_DIRECTION.UNDO, 1);
    expect(getPptxHistory(PATH).redo).toHaveLength(1);
    pushPptxHistory(PATH, editEntry(a, c));
    const state = getPptxHistory(PATH);
    expect(state.undo).toHaveLength(1);
    expect(state.redo).toHaveLength(0);
    expect(state.base).toBe(BASE);
  });

  it("超出步数上限丢最旧的", () => {
    let prev = deck("0");
    const first = prev;
    for (let index = 1; index <= PPTX_HISTORY_LIMIT + 5; index += 1) {
      const next = deck(String(index));
      pushPptxHistory(PATH, editEntry(prev, next));
      prev = next;
    }
    const { undo } = getPptxHistory(PATH);
    expect(undo).toHaveLength(PPTX_HISTORY_LIMIT);
    expect((undo[0] as PptxEditEntry).before).not.toBe(first);
  });

  it("mergeKey 相同、时间相近、首尾相接的改动并成一步", () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushPptxHistory(PATH, editEntry(a, b, { mergeKey: "color", at: 1000 }));
    pushPptxHistory(PATH, editEntry(b, c, { mergeKey: "color", at: 1000 + PPTX_HISTORY_MERGE_MS }));
    const { undo } = getPptxHistory(PATH);
    expect(undo).toHaveLength(1);
    expect(undo[0]).toMatchObject({ before: a, after: c });
  });

  it("隔得太久、mergeKey 不同或没有 mergeKey 时不并", () => {
    const [a, b, c, d, e] = [deck("a"), deck("b"), deck("c"), deck("d"), deck("e")];
    pushPptxHistory(PATH, editEntry(a, b, { mergeKey: "color", at: 1000 }));
    const late = 1001 + PPTX_HISTORY_MERGE_MS;
    pushPptxHistory(PATH, editEntry(b, c, { mergeKey: "color", at: late }));
    pushPptxHistory(PATH, editEntry(c, d, { mergeKey: "size", at: late + 1 }));
    pushPptxHistory(PATH, editEntry(d, e));
    expect(getPptxHistory(PATH).undo).toHaveLength(4);
  });

  it("字节没变的写入不入栈；MIME 前缀写法不同不算变", () => {
    pushPptxWriteHistory(PATH, { label: "新建批注", before: BASE, after: "data:;base64,AAAA" });
    expect(getPptxHistory(PATH).undo).toHaveLength(0);
    expect(samePptxBytes(BASE, "data:;base64,AAAA")).toBe(true);
    expect(samePptxBytes(BASE, SAVED)).toBe(false);
  });

  it("写盘条目和保存点入栈后基线换成写出的字节", () => {
    pushPptxSavePoint(PATH, { before: BASE, after: SAVED, dirtyModel: deck("a") });
    const state = getPptxHistory(PATH);
    expect(state.base).toBe(SAVED);
    expect(state.undo[0]).toMatchObject({ kind: PPTX_HISTORY_ENTRY.WRITE, label: null });
    pushPptxWriteHistory(PATH, { label: "新建批注", before: SAVED, after: BASE });
    expect(getPptxHistory(PATH).undo[1]).toMatchObject({ label: "新建批注" });
  });
});

describe("commitPptxHistoryStep", () => {
  it("撤销把栈顶挪到重做栈，重做再挪回来", () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushPptxHistory(PATH, editEntry(a, b));
    pushPptxHistory(PATH, editEntry(b, c));
    commitPptxHistoryStep(PATH, PPTX_HISTORY_DIRECTION.UNDO, 1);
    let state = getPptxHistory(PATH);
    expect(state.undo).toHaveLength(1);
    expect(state.redo[0]).toMatchObject({ before: b, after: c });
    commitPptxHistoryStep(PATH, PPTX_HISTORY_DIRECTION.REDO, 1);
    state = getPptxHistory(PATH);
    expect(state.undo).toHaveLength(2);
    expect(state.redo).toHaveLength(0);
  });
});

describe("syncPptxHistoryOnLoad", () => {
  it("字节和基线一致且没有未保存修改：保留", () => {
    pushPptxHistory(PATH, editEntry(deck("a"), deck("b")));
    syncPptxHistoryOnLoad(PATH, BASE);
    expect(getPptxHistory(PATH).undo).toHaveLength(1);
  });

  it("字节对不上：清空", () => {
    pushPptxHistory(PATH, editEntry(deck("a"), deck("b")));
    syncPptxHistoryOnLoad(PATH, SAVED);
    expect(getPptxHistory(PATH).undo).toHaveLength(0);
  });

  it("离开时还有未保存修改（草稿已丢才会重新解析）：清空", () => {
    pushPptxHistory(PATH, editEntry(deck("a"), deck("b")));
    notePptxHistoryDirty(PATH, true);
    syncPptxHistoryOnLoad(PATH, BASE);
    expect(getPptxHistory(PATH).undo).toHaveLength(0);
  });
});

describe("runPptxExclusive", () => {
  it("同一个文件同时只跑一个，跑完放开；别的文件不受影响", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = runPptxExclusive(PATH, async () => {
      await gate;
      return 1;
    });
    expect(isPptxHistoryBusy(PATH)).toBe(true);
    expect(await runPptxExclusive(PATH, () => Promise.resolve(2))).toEqual({ ran: false });
    expect(await runPptxExclusive("D:/demo/other.pptx", () => Promise.resolve(3))).toEqual({
      ran: true,
      value: 3,
    });
    release();
    expect(await first).toEqual({ ran: true, value: 1 });
    expect(isPptxHistoryBusy(PATH)).toBe(false);
  });

  it("任务抛错也放开", async () => {
    await expect(runPptxExclusive(PATH, () => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    expect(isPptxHistoryBusy(PATH)).toBe(false);
  });
});
