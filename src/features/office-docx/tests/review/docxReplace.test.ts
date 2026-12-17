import { describe, expect, it } from "vitest";

import { replaceAllDocxMatches, replaceDocxMatch } from "../../model/docxReplace";
import type { DocxReplaceQuery } from "../../model/docxReplaceTypes";
import { DOCX_RANGE_EDIT_ERROR } from "../../selection/docxSelectionTypes";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";
import {
  DIRECT,
  ME,
  TRACKED,
  at,
  ids,
  modelOf,
  ok,
  opsOf,
  paragraphs,
  table,
  texts,
  wireIdsOf,
} from "../__fixtures__/docxRangeFixtures";

const LOOSE = { matchCase: false, wholeWord: false };
const q = (query: string, replacement: string, options = LOOSE): DocxReplaceQuery => ({
  query,
  options,
  replacement,
});
const DOC = modelOf([
  paragraph("p0", [run("a", "Cat and cat")]),
  table("tbl0"),
  paragraph("p1", [run("b", "a cat, a CAT")]),
]);

describe("replaceDocxMatch", () => {
  it("recounts the paragraph's current text and replaces the n-th match as one undo step", () => {
    const r = ok(
      replaceDocxMatch(DOC, { paragraphId: "p1", ordinalInParagraph: 1 }, q("cat", "dog"), DIRECT),
    );
    expect(texts(r.model)).toEqual(["Cat and cat", "tbl0", "a cat, a dog"]);
    expect(ids(r.model)).toEqual(ids(DOC));
    expect(r.caret).toEqual(at("p1", 12));
    expect(r.undo).toEqual({ before: DOC, after: r.model });
  });

  it("refuses matches it cannot reach with the range-edit codes", () => {
    const stale = replaceDocxMatch(
      DOC,
      { paragraphId: "p0", ordinalInParagraph: 2 },
      q("cat", "x"),
      DIRECT,
    );
    expect(stale).toMatchObject({ ok: false, code: DOCX_RANGE_EDIT_ERROR.STALE_POINT });
    const cell = replaceDocxMatch(
      DOC,
      { paragraphId: "tbl0-r0c0-p0", ordinalInParagraph: 0 },
      q("cell", "x"),
      DIRECT,
    );
    expect(cell).toMatchObject({ ok: false, code: DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY });
    const gone = replaceDocxMatch(
      DOC,
      { paragraphId: "nope", ordinalInParagraph: 0 },
      q("cat", "x"),
      DIRECT,
    );
    expect(gone).toMatchObject({ ok: false, code: DOCX_RANGE_EDIT_ERROR.STALE_POINT });
    const readOnly = replaceDocxMatch(
      DOC,
      { paragraphId: "p0", ordinalInParagraph: 0 },
      q("cat", "x"),
      {
        ...DIRECT,
        readOnly: true,
      },
    );
    expect(readOnly).toMatchObject({ ok: false, code: DOCX_RANGE_EDIT_ERROR.READ_ONLY });
  });

  it("honours match case and whole word like the find bar", () => {
    const model = modelOf([paragraph("p0", [run("a", "cat Cat cats")])]);
    const strict = { matchCase: true, wholeWord: true };
    const r = ok(
      replaceDocxMatch(
        model,
        { paragraphId: "p0", ordinalInParagraph: 0 },
        q("Cat", "Dog", strict),
        DIRECT,
      ),
    );
    expect(texts(r.model)).toEqual(["cat Dog cats"]);
  });
});

describe("replaceAllDocxMatches", () => {
  it("replaces every body match, counts table matches as skipped and keeps keys", () => {
    const r = replaceAllDocxMatches(DOC, q("cat", "dog"), DIRECT);
    expect(texts(r.model)).toEqual(["dog and dog", "tbl0", "a dog, a dog"]);
    expect(ids(r.model)).toEqual(ids(DOC));
    expect(r).toMatchObject({ replaced: 4, skipped: {}, truncated: false });
    expect(r.undo).toEqual({ before: DOC, after: r.model });
    const withCell = replaceAllDocxMatches(DOC, q("cell", "x"), DIRECT);
    expect(withCell).toMatchObject({ replaced: 0, skipped: { outsideBody: 1 } });
    expect(withCell.model).toBe(DOC);
  });

  it("saves as range ops whose positions match the worker at each step", () => {
    const r = replaceAllDocxMatches(DOC, q("cat", "dog"), DIRECT);
    const ops = opsOf(DOC, r.model);
    expect(ops.map((op) => op.kind)).toEqual(Array(4).fill("docx_replace_range"));
    expect(ops.map(wireIdsOf)).toEqual([
      ["p0", "p0"],
      ["p0", "p0"],
      ["p1", "p1"],
      ["p1", "p1"],
    ]);
    expect(ops.map((op) => (op.kind === "docx_replace_range" ? op.start.offset : null))).toEqual([
      0, 8, 2, 9,
    ]);
  });

  it("follows a paragraph that a line break in the replacement splits", () => {
    const model = modelOf([paragraph("p0", [run("a", "a-b-c")]), paragraph("p1", [run("b", "x")])]);
    const r = replaceAllDocxMatches(model, q("-", "\n"), DIRECT);
    expect(texts(r.model)).toEqual(["a", "b", "c", "x"]);
    expect(r.replaced).toBe(2);
    expect(ids(r.model).slice(2)).toEqual(["p0", "p1"]);
  });

  it("skips locked paragraphs and a read-only document by refusal code", () => {
    const locked = replaceAllDocxMatches(DOC, q("cat", "dog"), {
      ...DIRECT,
      isLocked: (block) => block.id === "p1",
    });
    expect(texts(locked.model)).toEqual(["dog and dog", "tbl0", "a cat, a CAT"]);
    expect(locked).toMatchObject({ replaced: 2, skipped: { locked: 2 } });
    const readOnly = replaceAllDocxMatches(DOC, q("cat", "dog"), { ...DIRECT, readOnly: true });
    expect(readOnly).toMatchObject({ replaced: 0, skipped: { readOnly: 4 } });
    expect(readOnly.model).toBe(DOC);
  });

  it("writes tracked replacements with the deleted text kept as revisions", () => {
    const r = replaceAllDocxMatches(DOC, q("cat", "dog"), TRACKED);
    expect(texts(r.model)).toEqual(["dog and dog", "tbl0", "a dog, a dog"]);
    const first = paragraphs(r.model)[0];
    expect(first.runs.filter((x) => x.deletedText).map((x) => x.deletedText)).toEqual([
      "Cat",
      "cat",
    ]);
    const ops = opsOf(DOC, r.model);
    expect(ops.every((op) => op.kind === "docx_replace_range" && op.tracked?.author === ME)).toBe(
      true,
    );
  });

  it("stops at the limit and reports it", () => {
    const r = replaceAllDocxMatches(DOC, q("cat", "dog"), DIRECT, 3);
    expect(texts(r.model)).toEqual(["dog and dog", "tbl0", "a dog, a CAT"]);
    expect(r).toMatchObject({ replaced: 3, truncated: true });
  });

  it("does nothing for a blank query", () => {
    const r = replaceAllDocxMatches(DOC, q("  ", "x"), DIRECT);
    expect(r).toMatchObject({ model: DOC, replaced: 0, truncated: false });
  });
});
