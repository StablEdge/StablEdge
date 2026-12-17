// @vitest-environment node
/**
 * 撤销栈端到端（真实 worker）：每种操作「做 → 撤销 → 重做」，逐字节 + SHA-256 比对磁盘，
 * 并按重新解析的 model 核对修订、批注集合；编辑器的基线与 model 跟着磁盘走。
 */
import { afterEach, describe, expect, it } from "vitest";

import { clearAllDocxHistory, getDocxHistory } from "../../history/docxHistoryStore";
import type { DocxReviewIntent } from "../../ui/review/docxReviewActions";
import { dataUrlSha256 } from "../../ui/review/docxReviewActions";
import {
  bytesOf,
  loadDocxWorker,
  snapshotOf,
  type DocxHistoryHarness,
} from "./__fixtures__/docxHistoryHarness";
import {
  PLAIN_PARAGRAPH,
  ROOT_COMMENT,
  reviewHarness,
  revisionOf,
} from "./__fixtures__/docxHistoryFixtures";

const worker = await loadDocxWorker();
const PATH = "C:/w/history.docx";
const OK_WRITE = { ok: true, wrote: true };

afterEach(() => clearAllDocxHistory());

/** 编辑器与磁盘一致：基线字节相同，original 就是磁盘内容的解析结果，且没有未保存修改。 */
async function expectEditorOnDisk(harness: DocxHistoryHarness) {
  expect(bytesOf(harness.state.base)).toEqual(bytesOf(harness.state.disk));
  expect(harness.state.original).toEqual(await harness.deps.inspect(harness.state.disk));
  expect(harness.isDirty()).toBe(false);
}

/** 做 → 撤销 → 重做；返回操作前后的快照供各用例核对集合变化。 */
async function roundTrip(harness: DocxHistoryHarness, act: () => Promise<void>) {
  const beforeBytes = bytesOf(harness.state.disk);
  const before = await snapshotOf(harness);
  const undoDepth = getDocxHistory(PATH).undo.length;
  await act();
  const afterBytes = bytesOf(harness.state.disk);
  const after = await snapshotOf(harness);
  expect(after.hash).not.toBe(before.hash);

  expect(await harness.undo()).toEqual(OK_WRITE);
  expect(bytesOf(harness.state.disk)).toEqual(beforeBytes);
  expect(await snapshotOf(harness)).toEqual(before);
  expect(getDocxHistory(PATH).undo.length).toBe(undoDepth);
  await expectEditorOnDisk(harness);

  expect(await harness.redo()).toEqual(OK_WRITE);
  expect(bytesOf(harness.state.disk)).toEqual(afterBytes);
  expect(await snapshotOf(harness)).toEqual(after);
  expect(getDocxHistory(PATH).redo).toHaveLength(0);
  await expectEditorOnDisk(harness);
  return { before, after };
}

const ran = (harness: DocxHistoryHarness, intent: DocxReviewIntent) => async () => {
  expect(await harness.run(intent)).toMatchObject({ ok: true });
};

describe.skipIf(!worker)("undo / redo each review operation (real worker)", () => {
  const open = () => reviewHarness(PATH, worker!);

  it("parses the same bytes into the same model twice (ids are stable)", async () => {
    const harness = await open();
    const again = await harness.deps.inspect(harness.state.disk);
    expect(again).toEqual(await harness.deps.inspect(harness.state.disk));
  });

  it("accept one revision", async () => {
    const harness = await open();
    const revision = revisionOf(harness.state.original, "ins");
    const { before, after } = await roundTrip(harness, ran(harness, { kind: "accept", revision }));
    expect(before.revisions).toContain("ins:1:Alice");
    expect(after.revisions).not.toContain("ins:1:Alice");
    expect(after.revisions).toContain("del:2:Bob");
  });

  it("reject one revision", async () => {
    const harness = await open();
    const revision = revisionOf(harness.state.original, "del");
    const { after } = await roundTrip(harness, ran(harness, { kind: "reject", revision }));
    expect(after.revisions).toEqual(["ins:1:Alice"]);
    expect(after.texts[1]).toBe("Keep this text");
  });

  it.each([
    ["acceptAll", "Hello brave world", "Keep text"],
    ["rejectAll", "Hello world", "Keep this text"],
  ] as const)("%s is one step to undo and redo", async (kind, first, second) => {
    const harness = await open();
    const { before, after } = await roundTrip(harness, ran(harness, { kind }));
    expect(before.revisions).toHaveLength(2);
    expect(after.revisions).toEqual([]);
    expect(after.texts.slice(0, 2)).toEqual([first, second]);
  });

  it("add a comment", async () => {
    const harness = await open();
    const intent: DocxReviewIntent = {
      kind: "addComment",
      paragraphId: PLAIN_PARAGRAPH,
      start: 0,
      end: 5,
      text: "new note",
      author: "Ann",
    };
    const { before, after } = await roundTrip(harness, ran(harness, intent));
    expect(after.comments).toHaveLength(before.comments.length + 1);
    expect(after.comments.some((item) => item.includes(":new note:"))).toBe(true);
  });

  it("reply to a comment", async () => {
    const harness = await open();
    const intent: DocxReviewIntent = {
      kind: "reply",
      parentId: ROOT_COMMENT,
      text: "my reply",
      author: "Ann",
    };
    const { after } = await roundTrip(harness, ran(harness, intent));
    expect(after.comments.some((item) => item.includes(":my reply:"))).toBe(true);
  });

  it("resolve, then reopen a comment", async () => {
    const harness = await open();
    const resolve: DocxReviewIntent = { kind: "resolve", commentId: ROOT_COMMENT, done: true };
    const resolved = await roundTrip(harness, ran(harness, resolve));
    expect(resolved.before.comments[0]).toBe("5:root:false");
    expect(resolved.after.comments[0]).toBe("5:root:true");
    const reopen: DocxReviewIntent = { kind: "resolve", commentId: ROOT_COMMENT, done: false };
    const reopened = await roundTrip(harness, ran(harness, reopen));
    expect(reopened.after.comments[0]).toBe("5:root:false");
  });

  it("delete a comment thread", async () => {
    const harness = await open();
    const intent: DocxReviewIntent = { kind: "deleteComment", commentId: ROOT_COMMENT };
    const { before, after } = await roundTrip(harness, ran(harness, intent));
    expect(before.comments).toHaveLength(2);
    expect(after.comments).toEqual([]);
  });

  it("text edit + save: undo crosses the save point and the edit in one step", async () => {
    const harness = await open();
    const original = harness.state.model;
    const { after } = await roundTrip(harness, async () => {
      harness.editText(PLAIN_PARAGRAPH, "Edited paragraph");
      await harness.save();
    });
    expect(after.texts[3]).toBe("Edited paragraph");
    expect(getDocxHistory(PATH).undo).toHaveLength(2);
    // 撤销越过保存点后又回到文字修改之前：model 与打开时一致。
    expect(await harness.undo()).toEqual(OK_WRITE);
    expect(harness.state.model.blocks).toEqual(original.blocks);
  });

  it("checkpoint and write-back leave version entries the next operation recognizes", async () => {
    const harness = await open();
    const initialHash = await dataUrlSha256(harness.state.disk);
    await ran(harness, { kind: "acceptAll" })();
    // 版本点用空 ChangeSet 写入：字节不变，哈希登记进版本记录。
    expect(harness.state.versions[0]).toBe(initialHash);
    await harness.undo();
    expect(harness.state.versions.at(-1)).toBe(initialHash);
    const writes = harness.state.writes;
    await ran(harness, { kind: "rejectAll" })();
    // 撤销写回的那份已在版本记录里：不再补版本点，只写 1 次。
    expect(harness.state.writes).toBe(writes + 1);
  });
});
