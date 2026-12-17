import { describe, expect, it } from "vitest";

import { updateDocxParagraph } from "../../model/docxModel";
import { splitPastedText } from "../../model/docxRangeEdit";
import { diffBaseOf, shouldReloadAfterSave } from "../../model/docxRangeSave";
import { applyTrackedParagraphEdit } from "../../model/docxTrackedEdit";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";
import {
  ME,
  modelOf,
  THREE,
  ok,
  direct,
  tracked,
  opsOf,
  wireIdsOf,
} from "../__fixtures__/docxRangeFixtures";

describe("save: change set with position ids at execution time", () => {
  it("emits earlier edits, the range op, then later edits with positions after the replacement", () => {
    const edited = updateDocxParagraph(THREE, "p3", "AFTER");
    const r = ok(direct(edited, ["p0", 5], ["p2", 4], ["X"]));
    const later = updateDocxParagraph(updateDocxParagraph(r.model, "p3", "AFTER!"), "p2", "merged");
    const ops = opsOf(THREE, later);
    expect(ops).toEqual([
      { kind: "docx_replace_paragraph_text", paragraph_id: "p3", text: "AFTER" },
      {
        kind: "docx_replace_range",
        start: { paragraph_id: "p0", offset: 5 },
        end: { paragraph_id: "p2", offset: 4 },
        paragraphs: ["X"],
      },
      { kind: "docx_replace_paragraph_text", paragraph_id: "p0", text: "merged" },
      { kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: "AFTER!" },
    ]);
    expect(shouldReloadAfterSave({ doc_kind: "docx", ops })).toBe(true);
    // 撤销回到替换前的快照：日志一起回去，只剩替换前的段落改动。
    expect(opsOf(THREE, r.undo.before)).toEqual([ops[0]]);
  });

  it("counts hidden paragraphs (empty section paragraphs) and chains several replacements", () => {
    // p1 是不显示的空分节段：不在 blocks 里，但占一个位置号，直接改时随范围一起删掉。
    const model = modelOf([
      paragraph("p0", [run("a", "ab")]),
      paragraph("p2", [run("b", "cd")]),
      paragraph("p3", [run("c", "xy")]),
      paragraph("p4", [run("d", "zw")]),
    ]);
    const first = ok(direct(model, ["p0", 1], ["p2", 1], []));
    const second = ok(direct(first.model, ["p3", 1], ["p4", 1], ["Q"]));
    const ops = opsOf(model, updateDocxParagraph(second.model, "p2", "AD"));
    expect(ops.map(wireIdsOf)).toEqual([["p0", "p2"], ["p1", "p2"], "p0"]);
  });

  it("tracked edits after a tracked paste diff against the post-paste model and new positions", () => {
    const r = ok(tracked(THREE, ["p0", 5], ["p1", 3], ["X", "Y"]));
    const added = r.model.blocks[1].id;
    const edited = applyTrackedParagraphEdit(
      r.model,
      diffBaseOf(r.model, THREE),
      "p3",
      "after!",
      ME,
    );
    const ops = opsOf(THREE, updateDocxParagraph(edited, added, "X+"));
    expect(ops.map((op) => op.kind)).toEqual([
      "docx_replace_range",
      "docx_replace_paragraph_text",
      "docx_replace_paragraph_text",
    ]);
    expect(ops[0]).toMatchObject({ tracked: { author: ME } });
    expect(ops[1]).toMatchObject({ paragraph_id: "p1", text: "X+" });
    expect(ops[2]).toMatchObject({ paragraph_id: "p4", tracked: { author: ME } });
  });

  it("splits pasted plain text into paragraphs", () => {
    expect(splitPastedText("a\r\nb\nc\rd")).toEqual(["a", "b", "c", "d"]);
    expect(splitPastedText("one")).toEqual(["one"]);
  });
});
