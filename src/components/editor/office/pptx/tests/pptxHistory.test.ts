/**
 * runPptxHistoryStep 的正常路径：没保存的改动只换 model；保存点、立即写盘的操作把文件写回去；
 * 保存点和它前面的改动合成一步。失败时的收场见 pptxHistoryFailure.test.ts。
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  PPTX_HISTORY_FAILURE,
  canStepPptxHistory,
  planPptxHistoryStep,
} from "../history/pptxHistory";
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
  PARSED,
  PATH,
  deck,
  hostOf,
  kinds,
  pushEdit,
} from "./pptxHistoryHost";

const { UNDO, REDO } = PPTX_HISTORY_DIRECTION;

beforeEach(() => clearAllPptxHistory());

describe("runPptxHistoryStep：没保存的改动", () => {
  it("撤销设回改动前的 model，重做设回改动后的，报出所在页，不读盘也不写盘", async () => {
    const [a, b] = [deck("a"), deck("b")];
    pushEdit(a, b, FILE_A, 2);
    const { host, step } = hostOf({ base: FILE_A, model: b, dirty: true });
    expect(await step(UNDO)).toEqual({ ok: true, wrote: false, slideIndex: 2 });
    expect(host.model).toBe(a);
    expect(canStepPptxHistory(getPptxHistory(PATH), UNDO)).toBe(false);
    expect(canStepPptxHistory(getPptxHistory(PATH), REDO)).toBe(true);
    expect(await step(REDO)).toEqual({ ok: true, wrote: false, slideIndex: 2 });
    expect(host.model).toBe(b);
    expect(host.reads).toBe(0);
    expect(host.written).toEqual([]);
  });

  it("多步按后进先出", async () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushEdit(a, b);
    pushEdit(b, c);
    const { host, step } = hostOf({ base: FILE_A, model: c, dirty: true });
    await step(UNDO);
    expect(host.model).toBe(b);
    await step(UNDO);
    expect(host.model).toBe(a);
  });

  it("栈空：什么都不做", async () => {
    const model = deck("a");
    const { host, step } = hostOf({ base: FILE_A, model });
    expect(await step(UNDO)).toEqual({ ok: false, reason: PPTX_HISTORY_FAILURE.EMPTY });
    expect(host.model).toBe(model);
  });
});

describe("runPptxHistoryStep：保存点", () => {
  it("保存点和它前面的改动合成一步：文件写回保存前，model 回到改动前；重做对称", async () => {
    const [a, b] = [deck("a"), deck("b")];
    pushEdit(a, b, FILE_A, 3);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
    const { host, step } = hostOf({ base: FILE_B, model: b });
    expect(canStepPptxHistory(getPptxHistory(PATH), UNDO)).toBe(true);

    expect(await step(UNDO)).toEqual({ ok: true, wrote: true, slideIndex: 3 });
    expect(host.written).toEqual([FILE_A]);
    expect(host.base).toBe(FILE_A);
    expect(host.model).toBe(a);
    expect(host.noted).toBe(1);
    expect(getPptxHistory(PATH).undo).toEqual([]);
    expect(kinds(getPptxHistory(PATH).redo)).toEqual(["write", "edit"]);
    expect(getPptxHistory(PATH).base).toBe(FILE_A);

    expect(await step(REDO)).toEqual({ ok: true, wrote: true, slideIndex: 3 });
    expect(host.written).toEqual([FILE_A, FILE_B]);
    expect(host.base).toBe(FILE_B);
    expect(host.model).toBe(PARSED[FILE_B]);
    expect(kinds(getPptxHistory(PATH).undo)).toEqual(["edit", "write"]);
    expect(getPptxHistory(PATH).redo).toEqual([]);
    expect(getPptxHistory(PATH).base).toBe(FILE_B);
  });

  it("两处改动一起保存后撤一步：回到「前一处已改、还没保存」", async () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushEdit(a, b);
    pushEdit(b, c);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: c });
    const { host, step } = hostOf({ base: FILE_B, model: c });
    expect(await step(UNDO)).toEqual({ ok: true, wrote: true, slideIndex: 0 });
    expect(host.base).toBe(FILE_A);
    expect(host.model).toBe(b);
    expect(kinds(getPptxHistory(PATH).undo)).toEqual(["edit"]);
    // 剩下那一步是没保存的改动：不再动文件。
    expect(await step(UNDO)).toEqual({ ok: true, wrote: false, slideIndex: 0 });
    expect(host.model).toBe(a);
    expect(host.written).toEqual([FILE_A]);
  });

  it("保存点下面没有改动（更早的步被裁掉了）：单独撤，model 回到保存前那份没保存的", async () => {
    const dirtyModel = deck("dirty");
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel });
    const { host, step } = hostOf({ base: FILE_B, model: deck("saved") });
    expect(await step(UNDO)).toEqual({ ok: true, wrote: true, slideIndex: null });
    expect(host.base).toBe(FILE_A);
    expect(host.model).toBe(dirtyModel);
  });

  it("保存后又改：先撤这次改动（不动文件），再撤保存", async () => {
    const [a, b, c] = [deck("a"), deck("b"), deck("c")];
    pushEdit(a, b);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
    pushEdit(b, c, FILE_B);
    const { host, step } = hostOf({ base: FILE_B, model: c, dirty: true });
    expect(await step(UNDO)).toEqual({ ok: true, wrote: false, slideIndex: 0 });
    expect(host.written).toEqual([]);
    host.dirty = false;
    expect(await step(UNDO)).toEqual({ ok: true, wrote: true, slideIndex: 0 });
    expect(host.written).toEqual([FILE_A]);
    expect(host.model).toBe(a);
  });
});

describe("runPptxHistoryStep：立即写盘的操作（批注等）", () => {
  it("撤销把文件写回操作前并按它重新解析，重做写回操作后；不报页码", async () => {
    pushPptxWriteHistory(PATH, { label: "添加批注", before: FILE_A, after: FILE_B });
    const { host, step } = hostOf({ base: FILE_B, model: PARSED[FILE_B] });
    expect(await step(UNDO)).toEqual({ ok: true, wrote: true, slideIndex: null });
    expect(host.written).toEqual([FILE_A]);
    expect(host.model).toBe(PARSED[FILE_A]);
    expect(await step(REDO)).toEqual({ ok: true, wrote: true, slideIndex: null });
    expect(host.written).toEqual([FILE_A, FILE_B]);
    expect(host.model).toBe(PARSED[FILE_B]);
  });

  it("改动 → 自动保存 → 批注：第一步只撤批注，第二步把保存和改动一起撤", async () => {
    const [a, b] = [deck("a"), deck("b")];
    pushEdit(a, b);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
    pushPptxWriteHistory(PATH, { label: "添加批注", before: FILE_B, after: FILE_C });
    const { host, step } = hostOf({ base: FILE_C, model: PARSED[FILE_C] });
    await step(UNDO);
    expect(host.written).toEqual([FILE_B]);
    expect(kinds(getPptxHistory(PATH).undo)).toEqual(["edit", "write"]);
    await step(UNDO);
    expect(host.written).toEqual([FILE_B, FILE_A]);
    expect(host.model).toBe(a);
    expect(getPptxHistory(PATH).undo).toEqual([]);
    expect(getPptxHistory(PATH).redo).toHaveLength(3);
  });
});

describe("planPptxHistoryStep", () => {
  it("撤销：栈顶保存点 + 下面的改动合成一步；带名字的写盘条目不合", () => {
    const [a, b] = [deck("a"), deck("b")];
    pushEdit(a, b);
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: b });
    expect(kinds(planPptxHistoryStep(getPptxHistory(PATH), UNDO))).toEqual(["write", "edit"]);
    pushPptxWriteHistory(PATH, { label: "添加批注", before: FILE_B, after: FILE_C });
    expect(kinds(planPptxHistoryStep(getPptxHistory(PATH), UNDO))).toEqual(["write"]);
    expect(planPptxHistoryStep(getPptxHistory(PATH), REDO)).toEqual([]);
  });

  it("连着两个保存点不合：一次只撤一个", () => {
    pushPptxSavePoint(PATH, { before: FILE_A, after: FILE_B, dirtyModel: deck("b") });
    pushPptxSavePoint(PATH, { before: FILE_B, after: FILE_C, dirtyModel: deck("c") });
    expect(planPptxHistoryStep(getPptxHistory(PATH), UNDO)).toHaveLength(1);
  });
});
