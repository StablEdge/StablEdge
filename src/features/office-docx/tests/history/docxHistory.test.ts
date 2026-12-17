/** runDocxHistoryStep 的失败路径与合成规则（假磁盘 + 假会话；真实字节见 docxHistoryWorker*.test.ts）。 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OfficeSaveResult } from "../../../office-save/officeSaveService";
import {
  DOCX_HISTORY_FAILURE,
  planDocxHistoryStep,
  runDocxHistoryStep,
  type DocxHistoryDeps,
  type DocxHistoryPort,
} from "../../history/docxHistory";
import {
  DOCX_HISTORY_DIRECTION,
  DOCX_HISTORY_ENTRY,
  DOCX_HISTORY_SAVE_LABEL,
  clearAllDocxHistory,
  getDocxHistory,
  pushDocxHistory,
  type DocxHistoryEntry,
  type DocxHistoryLabel,
} from "../../history/docxHistoryStore";
import type { DocxModel } from "../../model/docxModel";
import { REV_A, REV_B, docWith } from "../__fixtures__/docxReviewActionsFixtures";

const PATH = "C:/docs/h.docx";
const { UNDO, REDO } = DOCX_HISTORY_DIRECTION;
const url = (payload: string) => `data:application/docx;base64,${payload}`;
const A = url("QQ==");
const B = url("Qg==");
const M0 = docWith([]);
const M1 = docWith([REV_A]);
const M2 = docWith([REV_A, REV_B]);
const MB = docWith([REV_B]);

const text = (before: DocxModel, after: DocxModel, base = A): DocxHistoryEntry => ({
  kind: DOCX_HISTORY_ENTRY.TEXT,
  base,
  before,
  after,
});
const write = (label: DocxHistoryLabel, dirtyModel?: DocxModel): DocxHistoryEntry => ({
  kind: DOCX_HISTORY_ENTRY.WRITE,
  label,
  before: A,
  after: B,
  dirtyModel,
});

interface FakeOptions {
  base: string;
  model: DocxModel;
  original?: DocxModel;
  /** 第 n 次写（从 1 起）抛错。 */
  failWrite?: number[];
  /** 写出的字节与请求不同。 */
  mangle?: boolean;
  failInspect?: boolean;
}

function fake(options: FakeOptions) {
  const parsed: Record<string, DocxModel> = { [A]: M0, [B]: MB };
  const original = options.original ?? options.model;
  const s = {
    disk: options.base,
    base: options.base,
    original,
    model: options.model,
    dirty: options.model !== original,
    writes: 0,
  };
  const port: DocxHistoryPort = {
    flush: vi.fn(async () => {}),
    baseDataUrl: () => s.base,
    original: () => s.original,
    model: () => s.model,
    isDirty: () => s.dirty,
    setModel: vi.fn((model: DocxModel) => {
      s.model = model;
      s.dirty = model !== s.original;
    }),
    noteWritten: vi.fn(),
    rebase: vi.fn((dataUrl: string, next?: DocxModel) => {
      s.base = dataUrl;
      if (!next) return;
      s.original = next;
      s.model = next;
      s.dirty = false;
    }),
  };
  const deps: DocxHistoryDeps = {
    readDisk: vi.fn(async () => s.disk),
    write: vi.fn(async (target: string, ops, onWritten: (r: OfficeSaveResult) => void) => {
      expect(ops).toEqual([]);
      s.writes += 1;
      if (options.failWrite?.includes(s.writes)) throw new Error("disk full");
      s.disk = options.mangle ? url(`bWFuZ2xl${s.writes}`) : target;
      const result = { dataUrl: s.disk, byteSize: 1, modifiedMs: s.writes };
      onWritten(result);
      return result;
    }),
    inspect: vi.fn(async (dataUrl: string) => {
      const model = parsed[dataUrl];
      if (options.failInspect || !model) throw new Error("bad docx");
      return model;
    }),
  };
  const step = (direction: typeof UNDO | typeof REDO) =>
    runDocxHistoryStep(direction, PATH, port, deps);
  return { s, port, deps, step };
}

const depth = () => [getDocxHistory(PATH).undo.length, getDocxHistory(PATH).redo.length];

afterEach(() => clearAllDocxHistory());

describe("planDocxHistoryStep", () => {
  const plan = (entries: DocxHistoryEntry[], direction: typeof UNDO | typeof REDO) =>
    planDocxHistoryStep(
      direction === UNDO
        ? { undo: entries, redo: [], base: null, dirty: false }
        : { undo: [], redo: entries, base: null, dirty: false },
      direction,
    ).map((entry) => (entry.kind === DOCX_HISTORY_ENTRY.TEXT ? "T" : entry.label));

  it("undo merges a save point with the text entry below it; redo mirrors it", () => {
    expect(plan([text(M0, M1), write(DOCX_HISTORY_SAVE_LABEL)], UNDO)).toEqual(["save", "T"]);
    expect(plan([write(DOCX_HISTORY_SAVE_LABEL), text(M0, M1)], REDO)).toEqual(["T", "save"]);
  });

  it("does not merge a save point with a review write or a lone save/text", () => {
    expect(plan([write("accept"), write(DOCX_HISTORY_SAVE_LABEL)], UNDO)).toEqual(["save"]);
    expect(plan([write(DOCX_HISTORY_SAVE_LABEL), text(M0, M1)], UNDO)).toEqual(["T"]);
    expect(plan([text(M0, M1), write(DOCX_HISTORY_SAVE_LABEL)], REDO)).toEqual(["save"]);
    expect(plan([], UNDO)).toEqual([]);
  });
});

describe("runDocxHistoryStep", () => {
  it("text-only steps never read or write the disk", async () => {
    pushDocxHistory(PATH, text(M0, M1));
    const env = fake({ base: A, model: M1, original: M0 });
    expect(await env.step(UNDO)).toEqual({ ok: true, wrote: false });
    expect(env.s.model).toBe(M0);
    expect(await env.step(REDO)).toEqual({ ok: true, wrote: false });
    expect(env.s.model).toBe(M1);
    expect(env.deps.readDisk).not.toHaveBeenCalled();
    expect(env.deps.write).not.toHaveBeenCalled();
  });

  it("reports EMPTY when there is nothing to undo or redo", async () => {
    const env = fake({ base: A, model: M0 });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.EMPTY });
    expect(await env.step(REDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.EMPTY });
  });

  it("undo of a review write restores the before bytes and rebases on them", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB });
    expect(await env.step(UNDO)).toEqual({ ok: true, wrote: true });
    expect(env.s).toMatchObject({ disk: A, base: A, model: M0, dirty: false });
    expect(env.port.noteWritten).toHaveBeenCalledTimes(1);
    expect(depth()).toEqual([0, 1]);
  });

  it("aborts on conflict without writing; both stacks unchanged", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB });
    env.s.disk = url("WA==");
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.CONFLICT });
    expect(env.deps.write).not.toHaveBeenCalled();
    expect(depth()).toEqual([1, 0]);
    expect(env.s).toMatchObject({ base: B, model: MB });
  });

  it("treats an unreadable disk as a write failure and keeps the stack", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB });
    vi.mocked(env.deps.readDisk).mockRejectedValueOnce(new Error("locked"));
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.WRITE_FAILED });
    expect(depth()).toEqual([1, 0]);
  });

  it("clears history as STALE when the editor base is not where the stack expects", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: A, model: M0 });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.STALE });
    expect(depth()).toEqual([0, 0]);
    expect(env.deps.write).not.toHaveBeenCalled();
  });

  it("clears history as STALE when a merged text entry is not based on the save's before bytes", async () => {
    pushDocxHistory(PATH, text(M0, M1, url("Wg==")));
    pushDocxHistory(PATH, write(DOCX_HISTORY_SAVE_LABEL, M1));
    const env = fake({ base: B, model: MB });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.STALE });
    expect(depth()).toEqual([0, 0]);
  });

  it("undoing past a save point writes once and leaves the older unsaved text (dirty)", async () => {
    pushDocxHistory(PATH, text(M0, M1));
    pushDocxHistory(PATH, text(M1, M2));
    pushDocxHistory(PATH, write(DOCX_HISTORY_SAVE_LABEL, M2));
    const env = fake({ base: B, model: MB });
    expect(await env.step(UNDO)).toEqual({ ok: true, wrote: true });
    expect(env.s).toMatchObject({ disk: A, base: A, model: M1, dirty: true });
    expect(depth()).toEqual([1, 2]);
    expect(await env.step(REDO)).toEqual({ ok: true, wrote: true });
    expect(env.s).toMatchObject({ disk: B, base: B, model: MB, dirty: false });
    expect(env.deps.write).toHaveBeenCalledTimes(2);
    expect(depth()).toEqual([3, 0]);
  });

  it("redo [text, save] whose write fails rolls the model back and keeps the stack", async () => {
    pushDocxHistory(PATH, text(M0, M1));
    pushDocxHistory(PATH, text(M1, M2));
    pushDocxHistory(PATH, write(DOCX_HISTORY_SAVE_LABEL, M2));
    const env = fake({ base: B, model: MB, failWrite: [2] });
    await env.step(UNDO);
    const outcome = await env.step(REDO);
    expect(outcome).toMatchObject({ ok: false, reason: DOCX_HISTORY_FAILURE.WRITE_FAILED });
    expect(env.s).toMatchObject({ disk: A, base: A, model: M1 });
    expect(depth()).toEqual([1, 2]);
  });

  it("reload failure after a write puts the old bytes back and keeps the stack", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB, failInspect: true });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.RELOAD_FAILED });
    expect(env.deps.write).toHaveBeenCalledTimes(2);
    expect(env.s).toMatchObject({ disk: B, base: B, model: MB });
    expect(depth()).toEqual([1, 0]);
  });

  it("if the rollback write also fails, trusts the disk and clears history", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB, failInspect: true, failWrite: [2] });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.RELOAD_FAILED });
    expect(env.s).toMatchObject({ disk: A, base: A });
    expect(depth()).toEqual([0, 0]);
  });

  it("clears history as MISMATCH when the host could not write the bytes back verbatim", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: MB, mangle: true });
    expect(await env.step(UNDO)).toMatchObject({ reason: DOCX_HISTORY_FAILURE.MISMATCH });
    expect(env.s.base).toBe(env.s.disk);
    expect(depth()).toEqual([0, 0]);
  });

  it("records an untracked dirty edit first and undoes only that (no disk access)", async () => {
    pushDocxHistory(PATH, write("accept"));
    const env = fake({ base: B, model: M2, original: MB });
    expect(await env.step(UNDO)).toEqual({ ok: true, wrote: false });
    expect(env.s.model).toEqual(MB);
    expect(env.deps.write).not.toHaveBeenCalled();
    expect(depth()).toEqual([1, 1]);
  });

  it("flushes the paragraph being edited before planning", async () => {
    const env = fake({ base: A, model: M0 });
    vi.mocked(env.port.flush).mockImplementationOnce(async () => {
      pushDocxHistory(PATH, text(M0, M1));
      env.port.setModel(M1);
    });
    expect(await env.step(UNDO)).toEqual({ ok: true, wrote: false });
    expect(env.s.model).toBe(M0);
  });
});
