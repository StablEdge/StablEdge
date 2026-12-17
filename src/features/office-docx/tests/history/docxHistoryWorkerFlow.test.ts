// @vitest-environment node
/**
 * 撤销栈端到端（真实 worker）：跨类型按时间顺序回退、自动保存 / 手动保存点、冲突中止、新操作清空重做栈。
 */
import { afterEach, describe, expect, it } from "vitest";

import { DOCX_HISTORY_FAILURE } from "../../history/docxHistory";
import { clearAllDocxHistory, getDocxHistory } from "../../history/docxHistoryStore";
import { bytesOf, loadDocxWorker, snapshotOf } from "./__fixtures__/docxHistoryHarness";
import { PLAIN_PARAGRAPH, reviewHarness, revisionOf } from "./__fixtures__/docxHistoryFixtures";

const worker = await loadDocxWorker();
const PATH = "C:/w/flow.docx";
const OK_WRITE = { ok: true, wrote: true };
const OK_LOCAL = { ok: true, wrote: false };
const CONFLICT = { ok: false, reason: DOCX_HISTORY_FAILURE.CONFLICT };

afterEach(() => clearAllDocxHistory());

const textOf = (model: { blocks: { kind: string; text?: string }[] }, index: number) =>
  model.blocks[index]?.text;
const depth = () => {
  const state = getDocxHistory(PATH);
  return [state.undo.length, state.redo.length];
};

describe.skipIf(!worker)("undo / redo across operation types (real worker)", () => {
  const open = () => reviewHarness(PATH, worker!);

  it("text → comment (auto-save first) → text rolls back in time order and redoes forward", async () => {
    const h = await open();
    const initial = bytesOf(h.state.disk);
    h.editText(PLAIN_PARAGRAPH, "first edit");
    const comment = {
      kind: "addComment" as const,
      paragraphId: "p0",
      start: 0,
      end: 5,
      text: "c",
      author: "Ann",
    };
    expect(await h.run(comment)).toMatchObject({ ok: true });
    const saved = await snapshotOf(h);
    const commented = bytesOf(h.state.disk);
    h.editText(PLAIN_PARAGRAPH, "second edit");
    // 文字、自动保存点、批注、文字。
    expect(depth()).toEqual([4, 0]);

    const writes = h.state.writes;
    expect(await h.undo()).toEqual(OK_LOCAL);
    expect(h.state.writes).toBe(writes);
    expect(textOf(h.state.model, 3)).toBe("first edit");
    expect(h.isDirty()).toBe(false);

    expect(await h.undo()).toEqual(OK_WRITE);
    expect(saved.comments.length - (await snapshotOf(h)).comments.length).toBe(1);
    expect((await snapshotOf(h)).texts[3]).toBe("first edit");

    expect(await h.undo()).toEqual(OK_WRITE);
    expect(bytesOf(h.state.disk)).toEqual(initial);
    expect(textOf(h.state.model, 3)).toBe("Plain paragraph");
    expect(h.isDirty()).toBe(false);
    expect(depth()).toEqual([0, 4]);

    expect(await h.redo()).toEqual(OK_WRITE);
    expect((await snapshotOf(h)).texts[3]).toBe("first edit");
    expect(await h.redo()).toEqual(OK_WRITE);
    expect(bytesOf(h.state.disk)).toEqual(commented);
    expect(await h.redo()).toEqual(OK_LOCAL);
    expect(textOf(h.state.model, 3)).toBe("second edit");
    expect(h.isDirty()).toBe(true);
    expect(depth()).toEqual([4, 0]);
  });

  it("auto-save before accept → undo accept → undo again crosses the auto-save to the text edit", async () => {
    const h = await open();
    const initial = bytesOf(h.state.disk);
    h.editText(PLAIN_PARAGRAPH, "typed");
    const revision = revisionOf(h.state.original, "ins");
    expect(await h.run({ kind: "accept", revision })).toMatchObject({ ok: true });
    expect(await h.undo()).toEqual(OK_WRITE);
    const afterFirst = await snapshotOf(h);
    expect(afterFirst.revisions).toContain("ins:1:Alice");
    expect(afterFirst.texts[3]).toBe("typed");
    expect(await h.undo()).toEqual(OK_WRITE);
    expect(bytesOf(h.state.disk)).toEqual(initial);
    expect(textOf(h.state.model, 3)).toBe("Plain paragraph");
    expect(depth()).toEqual([0, 3]);
  });

  it("undo across a save keeps earlier edits unsaved (dirty) on the pre-save bytes", async () => {
    const h = await open();
    const initial = bytesOf(h.state.disk);
    h.editText(PLAIN_PARAGRAPH, "one");
    h.editText(PLAIN_PARAGRAPH, "one two");
    await h.save();
    expect(await h.undo()).toEqual(OK_WRITE);
    expect(bytesOf(h.state.disk)).toEqual(initial);
    expect(bytesOf(h.state.base)).toEqual(initial);
    expect(textOf(h.state.model, 3)).toBe("one");
    expect(h.isDirty()).toBe(true);
    expect(await h.redo()).toEqual(OK_WRITE);
    expect((await snapshotOf(h)).texts[3]).toBe("one two");
    expect(h.isDirty()).toBe(false);
  });

  it("a second save without edits writes nothing and adds no step", async () => {
    const h = await open();
    h.editText(PLAIN_PARAGRAPH, "saved once");
    await h.save();
    const writes = h.state.writes;
    expect(await h.save()).toEqual({ ok: true, result: null });
    expect(h.state.writes).toBe(writes);
    expect(depth()).toEqual([2, 0]);
  });

  it("undo / redo abort on an external change and keep both stacks", async () => {
    const h = await open();
    const initial = h.state.disk;
    expect(await h.run({ kind: "acceptAll" })).toMatchObject({ ok: true });
    const external = await worker!.build("<w:p><w:r><w:t>other</w:t></w:r></w:p>", {});
    h.externalWrite(`data:application/octet-stream;base64,${external}`);
    const writes = h.state.writes;
    expect(await h.undo()).toEqual(CONFLICT);
    expect(depth()).toEqual([1, 0]);
    expect(h.state.writes).toBe(writes);

    h.externalWrite(h.state.base);
    expect(await h.undo()).toEqual(OK_WRITE);
    h.externalWrite(`data:application/octet-stream;base64,${external}`);
    expect(await h.redo()).toEqual(CONFLICT);
    expect(depth()).toEqual([0, 1]);
    expect(bytesOf(h.state.base)).toEqual(bytesOf(initial));
  });

  it("a new operation after undo clears the redo stack", async () => {
    const h = await open();
    expect(await h.run({ kind: "acceptAll" })).toMatchObject({ ok: true });
    expect(await h.undo()).toEqual(OK_WRITE);
    expect(depth()).toEqual([0, 1]);
    expect(await h.run({ kind: "rejectAll" })).toMatchObject({ ok: true });
    expect(depth()).toEqual([1, 0]);
    expect(await h.redo()).toEqual({ ok: false, reason: DOCX_HISTORY_FAILURE.EMPTY });

    expect(await h.undo()).toEqual(OK_WRITE);
    h.editText(PLAIN_PARAGRAPH, "fresh");
    expect(depth()).toEqual([1, 0]);
  });
});
