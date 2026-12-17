/**
 * runPptxHistoryStep 失败时的收场：磁盘冲突、读写失败、写出的字节核对不上、重新解析失败，
 * 以及历史和编辑器对不上时清空。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { PPTX_HISTORY_FAILURE } from "../history/pptxHistory";
import {
  PPTX_HISTORY_DIRECTION,
  clearAllPptxHistory,
  getPptxHistory,
  pushPptxSavePoint,
  pushPptxWriteHistory,
} from "../history/pptxHistoryStore";
import {
  FILE_A,
  FILE_B,
  FILE_C,
  FILE_X,
  PARSED,
  PATH,
  deck,
  hostOf,
  pushEdit,
} from "./pptxHistoryHost";

const { UNDO, REDO } = PPTX_HISTORY_DIRECTION;

/** 改了一处并保存过：栈是 [改动, 保存点]，文件是保存后的。 */
function savedOnce() {
  const [a, b] = [deck("a"), deck("b")];
  pushEdit(a, b);
  pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
  return { a, b, ...hostOf({ base: FILE_B, model: b }) };
}

beforeEach(() => clearAllPptxHistory());

describe("runPptxHistoryStep：失败时的收场", () => {
  it("磁盘被别处改过：这一步不做，文件、model、栈都不变", async () => {
    const { b, host, step } = savedOnce();
    host.disk = FILE_X;
    expect(await step(UNDO)).toEqual({ ok: false, reason: PPTX_HISTORY_FAILURE.CONFLICT });
    expect(host.written).toEqual([]);
    expect(host.model).toBe(b);
    expect(host.base).toBe(FILE_B);
    expect(getPptxHistory(PATH).undo).toHaveLength(2);
  });

  it("读盘失败：按写入失败报，栈不变", async () => {
    const { host, step } = savedOnce();
    host.readError = true;
    const outcome = await step(UNDO);
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_HISTORY_FAILURE.WRITE_FAILED });
    expect(host.written).toEqual([]);
    expect(getPptxHistory(PATH).undo).toHaveLength(2);
  });

  it("写回失败：model 回到按键前，栈不变", async () => {
    const { a, host, step } = savedOnce();
    await step(UNDO);
    // 重做「改动 + 保存点」时写盘失败：model、文件、栈都停在按键前。
    host.failWriteAt = 2;
    const outcome = await step(REDO);
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_HISTORY_FAILURE.WRITE_FAILED });
    expect((outcome as { error?: Error }).error?.message).toBe("disk full");
    expect(host.model).toBe(a);
    expect(host.base).toBe(FILE_A);
    expect(host.disk).toBe(FILE_A);
    expect(getPptxHistory(PATH).redo).toHaveLength(2);
  });

  it("写出的内容和记录的不一致：以磁盘为准重新解析，清空历史", async () => {
    const { host, step } = savedOnce();
    host.mangle = FILE_X;
    expect(await step(UNDO)).toEqual({ ok: false, reason: PPTX_HISTORY_FAILURE.MISMATCH });
    expect(host.base).toBe(FILE_X);
    expect(host.model).toBe(PARSED[FILE_X]);
    expect(getPptxHistory(PATH).undo).toEqual([]);
    expect(getPptxHistory(PATH).redo).toEqual([]);
  });

  it("写回后重新解析失败：把文件写回按键前的内容，model 和栈不变", async () => {
    const { b, host, step } = savedOnce();
    host.failParse = FILE_A;
    const outcome = await step(UNDO);
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_HISTORY_FAILURE.RELOAD_FAILED });
    expect(host.written).toEqual([FILE_A, FILE_B]);
    expect(host.disk).toBe(FILE_B);
    expect(host.base).toBe(FILE_B);
    expect(host.model).toBe(b);
    expect(getPptxHistory(PATH).undo).toHaveLength(2);
  });

  it("重新解析失败、又写不回去：以磁盘现状为基线，清空历史", async () => {
    const { host, step } = savedOnce();
    host.failParse = FILE_A;
    host.failWriteAt = 2;
    const outcome = await step(UNDO);
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_HISTORY_FAILURE.RELOAD_FAILED });
    expect(host.base).toBe(FILE_A);
    expect(getPptxHistory(PATH).undo).toEqual([]);
  });
});

describe("runPptxHistoryStep：历史和编辑器对不上", () => {
  const stale = { ok: false, reason: PPTX_HISTORY_FAILURE.STALE };

  it("条目的字节基线和编辑器当前的不同：清空历史，model 和文件都不动", async () => {
    const model = deck("b");
    pushEdit(deck("a"), model);
    const { host, step } = hostOf({ base: FILE_B, model });
    expect(await step(UNDO)).toEqual(stale);
    expect(host.model).toBe(model);
    expect(host.written).toEqual([]);
    expect(getPptxHistory(PATH).undo).toEqual([]);
  });

  it("编辑器还没有基线：清空历史", async () => {
    pushEdit(deck("a"), deck("b"));
    const { step } = hostOf({ base: null, model: deck("b") });
    expect(await step(UNDO)).toEqual(stale);
  });

  it("栈顶是写盘条目，编辑器里却有没记进栈的未保存改动：清空历史，不写盘", async () => {
    pushPptxWriteHistory(PATH, { label: "添加批注", before: FILE_A, after: FILE_B });
    const { host, step } = hostOf({ base: FILE_B, model: deck("x"), dirty: true });
    expect(await step(UNDO)).toEqual(stale);
    expect(host.reads).toBe(0);
    expect(host.written).toEqual([]);
  });

  it("合成步里改动的基线不是保存前的字节：清空历史", async () => {
    const [a, b] = [deck("a"), deck("b")];
    pushEdit(a, b, FILE_C);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
    const { host, step } = hostOf({ base: FILE_B, model: b });
    expect(await step(UNDO)).toEqual(stale);
    expect(host.written).toEqual([]);
  });
});
