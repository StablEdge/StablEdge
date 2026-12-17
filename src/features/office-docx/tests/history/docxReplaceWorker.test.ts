// @vitest-environment node
/**
 * Word 全部替换端到端（真实 worker）：一次保存与逐条写入结果一致；一步撤销；替换词带换行拆段后
 * 后面段落的位置号仍对；修订模式保存后按磁盘重新解析出真实的删除与插入修订。
 */
import { afterEach, describe, expect, it } from "vitest";

import type { OfficeOp } from "../../../../generated/commands";
import {
  clearAllDocxHistory,
  DOCX_HISTORY_ENTRY,
  pushDocxHistory,
} from "../../history/docxHistoryStore";
import { buildDocxChangeSet } from "../../model/docxRangeSave";
import { replaceAllDocxMatches } from "../../model/docxReplace";
import {
  createHarness,
  loadDocxWorker,
  payloadOf,
  type DocxHistoryHarness,
  type DocxWorker,
} from "./__fixtures__/docxHistoryHarness";

const worker = await loadDocxWorker();
const PATH = "C:/w/replace.docx";
const LOOSE = { matchCase: false, wholeWord: false };
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

afterEach(() => clearAllDocxHistory());

const blocksOf = async (w: DocxWorker, base64: string) =>
  (await w.inspect(base64)).blocks.map((b) => (b.kind === "paragraph" ? b.text : b.kind));
const textsOf = (h: DocxHistoryHarness) =>
  h.state.model.blocks.map((b) => (b.kind === "paragraph" ? b.text : b.kind));

/** 与 useDocxReviewEditing.replacing.replaceAll 同口径：整次替换入一步撤销。 */
function replaceAll(
  h: DocxHistoryHarness,
  query: string,
  replacement: string,
  author: string | null = null,
) {
  const edit = {
    tracked: author === null ? null : { author },
    readOnly: false,
    isLocked: () => false,
  };
  const result = replaceAllDocxMatches(h.state.model, { query, options: LOOSE, replacement }, edit);
  if (result.model !== h.state.model) {
    h.state.model = result.model;
    const { before, after } = result.undo;
    pushDocxHistory(PATH, { kind: DOCX_HISTORY_ENTRY.TEXT, base: h.state.base, before, after });
  }
  return result;
}

describe.skipIf(!worker)("replace all through the editor (real worker)", () => {
  it("one save equals writing each replacement separately, and undo takes one step", async () => {
    const h = await createHarness(
      PATH,
      worker!,
      await worker!.build([p("cat one cat"), p("a Cat-cat"), p("plain")].join(""), {}),
    );
    const initial = payloadOf(h.state.disk);
    expect(replaceAll(h, "cat", "dog")).toMatchObject({ replaced: 4, skipped: {} });
    expect(await h.undo()).toEqual({ ok: true, wrote: false });
    expect(textsOf(h)).toEqual(["cat one cat", "a Cat-cat", "plain"]);
    expect(replaceAll(h, "cat", "dog")).toMatchObject({ replaced: 4 });

    const ops = buildDocxChangeSet(h.state.original, h.state.model).ops;
    expect(ops).toHaveLength(4);
    expect(await h.save()).toMatchObject({ ok: true });
    let stepwise = initial;
    for (const op of ops) stepwise = await worker!.apply(stepwise, [op as OfficeOp]);
    const saved = await blocksOf(worker!, payloadOf(h.state.disk));
    expect(saved).toEqual(await blocksOf(worker!, stepwise));
    expect(saved).toEqual(["dog one dog", "a dog-dog", "plain"]);
    expect(h.isDirty()).toBe(false);
  });

  it("a line break in the replacement splits paragraphs and later edits still land", async () => {
    const h = await createHarness(
      PATH,
      worker!,
      await worker!.build([p("a-b-c"), p("tail")].join(""), {}),
    );
    expect(replaceAll(h, "-", "\n")).toMatchObject({ replaced: 2 });
    // 「tail」的 key 仍是 p1；前面多了两段，保存时要写到位置号 p3。
    h.editText("p1", "TAIL");
    expect(buildDocxChangeSet(h.state.original, h.state.model).ops.at(-1)).toMatchObject({
      paragraph_id: "p3",
    });
    expect(await h.save()).toMatchObject({ ok: true });
    expect(await blocksOf(worker!, payloadOf(h.state.disk))).toEqual(["a", "b", "c", "TAIL"]);
  });

  it("tracked replace all becomes real deletions and insertions by the author", async () => {
    const h = await createHarness(
      PATH,
      worker!,
      await worker!.build([p("cat one cat"), p("plain")].join(""), {}),
    );
    expect(replaceAll(h, "cat", "dog", "Ann")).toMatchObject({ replaced: 2 });
    expect(await h.save()).toMatchObject({ ok: true });
    const model = h.state.model;
    expect(model.blocks.map((b) => (b.kind === "paragraph" ? b.text : b.kind))).toEqual([
      "dog one dog",
      "plain",
    ]);
    const kinds = (model.revisions ?? []).map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["del", "ins"]));
    expect((model.revisions ?? []).every((r) => r.author === "Ann")).toBe(true);
  });
});
