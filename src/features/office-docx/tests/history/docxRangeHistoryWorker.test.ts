// @vitest-environment node
/**
 * 跨段编辑端到端（真实 worker）：编辑 → 撤销 → 再编辑 → 一次保存，与逐步各写一次的结果一致；
 * 修订模式跨段删除保存后按磁盘重新解析出真实修订；本地 key 不变、保存时换算的位置号与 worker 一致。
 */
import { afterEach, describe, expect, it } from "vitest";

import type { OfficeOp } from "../../../../generated/commands";
import { clearAllDocxHistory } from "../../history/docxHistoryStore";
import { buildDocxChangeSet } from "../../model/docxRangeSave";
import {
  createHarness,
  loadDocxWorker,
  payloadOf,
  type DocxWorker,
} from "./__fixtures__/docxHistoryHarness";

const worker = await loadDocxWorker();
const PATH = "C:/w/range.docx";
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text: string) => `<w:p>${t(text)}</w:p>`;
const BODY = [p("Alpha one"), p("Beta two"), p("Gamma three"), p("Delta four")].join("");
const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });

afterEach(() => clearAllDocxHistory());

async function open(w: DocxWorker) {
  return createHarness(PATH, w, await w.build(BODY, {}));
}

const blocksOf = async (w: DocxWorker, base64: string) =>
  (await w.inspect(base64)).blocks.map((b) => [b.id, b.kind === "paragraph" ? b.text : b.kind]);

describe.skipIf(!worker)("cross-paragraph edit through the editor (real worker)", () => {
  it("edit → undo → edit → save equals writing each step separately", async () => {
    const h = await open(worker!);
    const initial = payloadOf(h.state.disk);
    h.editText("p0", "Alpha 1");
    expect(h.editRange({ start: at("p0", 6), end: at("p2", 6) }, ["X", "Y"])).toMatchObject({
      ok: true,
    });
    expect(await h.undo()).toEqual({ ok: true, wrote: false });
    expect(h.state.model.blocks.map((b) => (b.kind === "paragraph" ? b.text : ""))).toEqual([
      "Alpha 1",
      "Beta two",
      "Gamma three",
      "Delta four",
    ]);
    expect(h.editRange({ start: at("p1", 0), end: at("p2", 5) }, ["Z"])).toMatchObject({
      ok: true,
    });
    // key 不重排：「Delta four」还是 p3，保存时换算成替换后的位置号 p2。
    h.editText("p3", "Delta 4");
    const ops = buildDocxChangeSet(h.state.original, h.state.model).ops;
    expect(ops.map((op) => op.kind)).toEqual([
      "docx_replace_paragraph_text",
      "docx_replace_range",
      "docx_replace_paragraph_text",
    ]);
    expect(ops[2]).toMatchObject({ paragraph_id: "p2", text: "Delta 4" });

    expect(await h.save()).toMatchObject({ ok: true });
    let stepwise = initial;
    for (const op of ops) stepwise = await worker!.apply(stepwise, [op as OfficeOp]);
    const saved = await blocksOf(worker!, payloadOf(h.state.disk));
    expect(saved).toEqual(await blocksOf(worker!, stepwise));
    expect(saved).toEqual([
      ["p0", "Alpha 1"],
      ["p1", "Z three"],
      ["p2", "Delta 4"],
    ]);
    // 保存后重新解析：本地模型与磁盘一致，没有残留的日志。
    expect(h.state.model.rangeLog).toBeUndefined();
    expect(h.isDirty()).toBe(false);
  });

  it("tracked cross-paragraph delete becomes real deletions with a deleted paragraph mark", async () => {
    const h = await open(worker!);
    const result = h.editRange({ start: at("p0", 5), end: at("p1", 4) }, [], "Ann");
    expect(result).toMatchObject({ ok: true });
    expect(await h.save()).toMatchObject({ ok: true });
    const model = h.state.model;
    expect((model.revisions ?? []).map((r) => r.kind)).toEqual(
      expect.arrayContaining(["del", "markDel"]),
    );
    expect((model.revisions ?? []).every((r) => r.author === "Ann")).toBe(true);
    expect(model.blocks).toHaveLength(4);
  });

  it("multi-paragraph paste in revision mode keeps later paragraphs in step with the worker", async () => {
    const h = await open(worker!);
    h.editRange({ start: at("p0", 5), end: at("p0", 5) }, [" +", "new", ""], "Ann");
    // 「Gamma three」的 key 仍是 p2；前面多了两段，保存时要写到位置号 p4。
    h.editText("p2", "Gamma 3");
    expect(buildDocxChangeSet(h.state.original, h.state.model).ops.at(-1)).toMatchObject({
      paragraph_id: "p4",
    });
    expect(await h.save()).toMatchObject({ ok: true });
    const texts = (await blocksOf(worker!, payloadOf(h.state.disk))).map(([, text]) => text);
    expect(texts).toContain("Gamma 3");
    expect(texts).not.toContain("Gamma three");
  });
});
