import { describe, expect, it } from "vitest";

import {
  applyRangeEdit,
  checkRangeEdit,
  type DocxRangeEditFail,
  type DocxRangeEditOk,
} from "../../model/docxRangeEdit";
import { LOCAL_REVISION_PREFIX } from "../../model/docxTrackedEdit";
import { DOCX_RANGE_EDIT_ERROR } from "../../selection/docxSelectionTypes";
import { paragraphHasReviewMarks, type DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { paragraph, rev, run } from "../__fixtures__/docxReviewFixtures";
import {
  ME,
  BOLD,
  CENTER,
  DIRECT,
  modelOf,
  table,
  THREE,
  at,
  span,
  texts,
  ids,
  paragraphs,
  ok,
  direct,
  tracked,
} from "../__fixtures__/docxRangeFixtures";

describe("applyRangeEdit (direct)", () => {
  it("merges first and last paragraph, keeping the last paragraph's format and key", () => {
    const r = ok(direct(THREE, ["p0", 5], ["p2", 4], ["X"]));
    expect(texts(r.model)).toEqual(["HelloX end", "after"]);
    expect(ids(r.model)).toEqual(["p2", "p3"]);
    expect(r.model.blocks[0]).toMatchObject({ style: CENTER });
    expect(r.caret).toEqual(at("p2", 6));
    expect(r.undo).toEqual({ before: THREE, after: r.model });
  });

  it("pastes several paragraphs: new keys before the kept last paragraph, all in its format", () => {
    const r = ok(direct(THREE, ["p0", 6], ["p2", 5], ["A", "B", "C"]));
    expect(texts(r.model)).toEqual(["Hello A", "B", "Cend", "after"]);
    const [n1, n2, ...kept] = ids(r.model);
    expect(kept).toEqual(["p2", "p3"]);
    expect(new Set([n1, n2, ...ids(THREE)]).size).toBe(6);
    expect(paragraphs(r.model).every((b) => b.style.align === "center" || b.id === "p3")).toBe(
      true,
    );
    expect(r.caret).toEqual(at("p2", 1));
  });

  it("takes the character format of the first deleted character", () => {
    const model = modelOf([
      paragraph("p0", [run("a", "ab"), run("b", "cd", { style: BOLD })]),
      paragraph("p1", [run("c", "ef")]),
    ]);
    const merged = paragraphs(ok(direct(model, ["p0", 2], ["p1", 1], ["Z"])).model)[0];
    expect(merged.runs.find((x) => x.text === "Z")?.style).toEqual(BOLD);
  });

  it("deletes tables and section breaks inside the range and merges the sections", () => {
    const sections = [
      { page: THREE.page, blockCount: 1 },
      { page: { ...THREE.page, widthTwips: 16838 }, blockCount: 3 },
    ];
    const model = modelOf(
      [
        paragraph("p0", [run("a", "one")]),
        table("tbl0"),
        paragraph("p1", [run("b", "two")]),
        table("tbl1"),
      ],
      sections,
    );
    const r = ok(direct(model, ["p0", 1], ["p1", 1], []));
    expect(texts(r.model)).toEqual(["owo", "tbl1"]);
    expect(r.model.sections).toEqual([{ ...sections[1], blockCount: 2 }]);
  });

  it("handles empty paragraphs; deleting nothing at a caret changes nothing", () => {
    const model = modelOf([
      paragraph("p0", []),
      paragraph("p1", []),
      paragraph("p2", [run("a", "abc")]),
    ]);
    expect(texts(ok(direct(model, ["p0", 0], ["p2", 1], ["Z"])).model)).toEqual(["Zbc"]);
    const caret = ok(direct(model, ["p1", 0], ["p1", 0], [""]));
    expect(caret.model).toBe(model);
    expect(caret.caret).toEqual(at("p1", 0));
  });

  it("rejects endpoints outside body paragraphs, stale points and read-only", () => {
    const withTable = modelOf([table("tbl0"), ...THREE.blocks]);
    const code = (r: DocxRangeEditOk | DocxRangeEditFail) => (r.ok ? null : r.code);
    expect(code(direct(withTable, ["tbl0-r0c0-p0", 0], ["p1", 0], []))).toBe(
      DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY,
    );
    expect(code(direct(withTable, ["tbl0", 0], ["p1", 0], []))).toBe(
      DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY,
    );
    expect(code(direct(THREE, ["gone", 0], ["p1", 0], []))).toBe(DOCX_RANGE_EDIT_ERROR.STALE_POINT);
    expect(code(direct(THREE, ["p2", 0], ["p0", 1], []))).toBe(DOCX_RANGE_EDIT_ERROR.STALE_POINT);
    expect(code(direct(THREE, ["p0", 99], ["p1", 0], []))).toBe(DOCX_RANGE_EDIT_ERROR.STALE_POINT);
    const readOnly = applyRangeEdit(THREE, span(["p0", 0], ["p1", 0]), [], {
      ...DIRECT,
      readOnly: true,
    });
    expect(code(readOnly)).toBe(DOCX_RANGE_EDIT_ERROR.READ_ONLY);
  });

  it("blocks the whole edit when any block in the range is locked (no skipping)", () => {
    const model = modelOf([
      paragraph("p0", [run("a", "plain")]),
      paragraph("p1", [run("b", "ins", { revision: rev("ins") })]),
      table("tbl0", { rows: [{ id: "tbl0-r0", cells: [], revision: rev("ins") }] }),
      paragraph("p2", [run("c", "plain")]),
    ]);
    const isLocked = (block: DocxParagraphModel) => paragraphHasReviewMarks(block, new Set(["p2"]));
    const options = { ...DIRECT, isLocked };
    const range = span(["p0", 1], ["p2", 1]);
    const expected = {
      ok: false,
      code: DOCX_RANGE_EDIT_ERROR.LOCKED,
      blockIds: ["p1", "tbl0", "p2"],
    };
    expect(applyRangeEdit(model, range, ["x"], options)).toEqual(expected);
    expect(checkRangeEdit(model, range, options)).toEqual(expected);
    expect(checkRangeEdit(model, span(["p0", 1], ["p0", 2]), options)).toBeNull();
  });
});

describe("applyRangeEdit (tracked)", () => {
  it("marks deleted text and paragraph marks as deleted, keeping every paragraph and key", () => {
    const r = ok(tracked(THREE, ["p0", 5], ["p1", 3], []));
    expect(ids(r.model)).toEqual(["p0", "p1", "p2", "p3"]);
    const [first, second] = paragraphs(r.model);
    expect(first.markRevision).toMatchObject({ kind: "del", author: ME });
    expect(first.markRevision?.id.startsWith(LOCAL_REVISION_PREFIX)).toBe(true);
    expect(first.runs.map((x) => [x.text, x.deletedText ?? null])).toEqual([
      ["Hello", null],
      ["", " world"],
    ]);
    expect(second.text).toBe("dle");
    expect(second.markRevision ?? null).toBeNull();
    expect(r.caret).toEqual(at("p1", 0));
  });

  it("inserts new paragraphs with inserted marks before the last paragraph", () => {
    const r = ok(tracked(THREE, ["p0", 6], ["p1", 2], ["A", "B", "C"]));
    const blocks = paragraphs(r.model);
    expect(blocks.map((b) => b.text)).toEqual(["Hello ", "A", "B", "Cddle", "tail end", "after"]);
    expect(blocks.map((b) => b.markRevision?.kind ?? null)).toEqual([
      "del",
      "ins",
      "ins",
      null,
      null,
      null,
    ]);
    expect([blocks[0].id, ...ids(r.model).slice(3)]).toEqual(["p0", "p1", "p2", "p3"]);
    expect(r.caret).toEqual(at("p1", 1));
  });

  it("splits one paragraph at the caret", () => {
    const r = ok(tracked(THREE, ["p1", 3], ["p1", 3], ["X", "Y"]));
    expect(texts(r.model)).toEqual(["Hello world", "midX", "Ydle", "tail end", "after"]);
    expect(r.model.blocks[2].id).toBe("p1");
    expect(r.model.blocks[1]).toMatchObject({ markRevision: { kind: "ins" } });
  });

  it("rejects tables, section breaks and floating objects, naming the blocks", () => {
    const fail = (blockIds: string[]) => ({
      ok: false,
      code: DOCX_RANGE_EDIT_ERROR.TRACKED_UNSUPPORTED,
      blockIds,
    });
    const withTable = modelOf([THREE.blocks[0], table("tbl0"), THREE.blocks[1]]);
    expect(tracked(withTable, ["p0", 0], ["p1", 1], [])).toEqual(fail(["tbl0"]));
    const sections = [
      { page: THREE.page, blockCount: 1 },
      { page: THREE.page, blockCount: 3 },
    ];
    expect(tracked(modelOf(THREE.blocks, sections), ["p0", 0], ["p1", 1], [])).toEqual(
      fail(["p0"]),
    );
    const anchor = { id: "a1" } as unknown as NonNullable<DocxParagraphModel["anchors"]>[number];
    const floating = modelOf([
      THREE.blocks[0],
      paragraph("p1", [run("b", "x")], { anchors: [anchor] }),
      THREE.blocks[2],
    ]);
    expect(tracked(floating, ["p0", 0], ["p2", 1], [])).toEqual(fail(["p1"]));
  });
});
