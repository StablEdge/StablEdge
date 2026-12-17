import { describe, expect, it } from "vitest";

import type { DocxBlock, DocxRun } from "../../../../generated/commands";
import { cloneDocxModel, type DocxModel } from "../../model/docxModel";
import { buildDocxChangeSet } from "../../model/docxRangeSave";
import {
  applyTrackedParagraphEdit,
  diffParagraphText,
  hasTrackedOps,
  LOCAL_REVISION_PREFIX,
  trackedParagraphRuns,
} from "../../model/docxTrackedEdit";
import { paragraph, rev, run } from "../__fixtures__/docxReviewFixtures";

const ME = "王五";

function modelOf(blocks: DocxBlock[]): DocxModel {
  return {
    page: {
      widthTwips: 11906,
      heightTwips: 16838,
      margin: { topTwips: 1440, rightTwips: 1440, bottomTwips: 1440, leftTwips: 1440 },
    },
    blocks,
    images: [],
    twipsPerInch: 1440,
  };
}

/** 最终版口径：各 run.text 拼起来就是段落 text；被删文字只在 deletedText。 */
const finalText = (runs: DocxRun[]) => runs.map((item) => item.text).join("");
const deletedText = (runs: DocxRun[]) => runs.map((item) => item.deletedText ?? "").join("");

describe("diffParagraphText", () => {
  it("takes the common prefix and suffix", () => {
    expect(diffParagraphText("甲乙丙丁", "甲新丁")).toEqual({ start: 1, end: 3, inserted: "新" });
    expect(diffParagraphText("abc", "abc")).toEqual({ start: 3, end: 3, inserted: "" });
    expect(diffParagraphText("", "新")).toEqual({ start: 0, end: 0, inserted: "新" });
  });

  it("never splits a surrogate pair", () => {
    const diff = diffParagraphText("a😀b", "a😁b");
    expect(diff).toEqual({ start: 1, end: 3, inserted: "😁" });
  });
});

describe("trackedParagraphRuns", () => {
  it("writes a deletion and an insertion right after it", () => {
    const base = paragraph("p1", [run("r1", "甲乙丙丁")]);
    const runs = trackedParagraphRuns(base, "甲新丁", ME);

    expect(runs.map((item) => [item.text, item.deletedText ?? null, item.revision?.kind])).toEqual([
      ["甲", null, undefined],
      ["", "乙丙", "del"],
      ["新", null, "ins"],
      ["丁", null, undefined],
    ]);
    expect(finalText(runs)).toBe("甲新丁");
    expect(runs[1]!.revision).toMatchObject({ author: ME, date: null });
    expect(runs[1]!.revision!.id.startsWith(LOCAL_REVISION_PREFIX)).toBe(true);
    expect(new Set(runs.map((item) => item.id)).size).toBe(runs.length);
  });

  it("drops text deleted from the author's own insertion instead of marking it", () => {
    const base = paragraph("p1", [
      run("r1", "甲"),
      run("r2", "自己加", { revision: rev("ins", ME) }),
    ]);
    const runs = trackedParagraphRuns(base, "甲自", ME);

    expect(finalText(runs)).toBe("甲自");
    expect(deletedText(runs)).toBe("");
  });

  it("nests a deletion inside someone else's insertion", () => {
    const base = paragraph("p1", [run("r1", "别人加", { revision: rev("ins", "张三") })]);
    const runs = trackedParagraphRuns(base, "别人", ME);
    const deleted = runs.find((item) => item.deletedText);

    expect(deleted).toMatchObject({
      deletedText: "加",
      parentRevision: { kind: "ins", author: "张三" },
    });
    expect(deleted!.revision).toMatchObject({ kind: "del", author: ME });
  });

  it("keeps existing deletions in place and inserts into empty paragraphs", () => {
    const base = paragraph("p1", [
      run("r1", "", { revision: rev("del"), deletedText: "旧" }),
      run("r2", "乙"),
    ]);
    const runs = trackedParagraphRuns(base, "新乙", ME);
    expect(runs.map((item) => item.text || item.deletedText)).toEqual(["旧", "新", "乙"]);

    const empty = paragraph("p2", [run("r0", "")]);
    expect(finalText(trackedParagraphRuns(empty, "全新", ME))).toBe("全新");
  });
});

describe("applyTrackedParagraphEdit + buildDocxChangeSet", () => {
  const original = modelOf([
    paragraph("p1", [run("r1", "原文")]),
    paragraph("p2", [run("r2", "另一段")]),
  ]);

  it("keeps the edit as a pending draft op carrying tracked author", () => {
    const edited = applyTrackedParagraphEdit(
      cloneDocxModel(original),
      original,
      "p1",
      "原文新",
      ME,
    );
    const changeSet = buildDocxChangeSet(original, edited);

    expect(changeSet.ops).toEqual([
      {
        kind: "docx_replace_paragraph_text",
        paragraph_id: "p1",
        text: "原文新",
        tracked: { author: ME },
      },
    ]);
    expect(hasTrackedOps(changeSet.ops)).toBe(true);
    expect(edited.trackedEdits).toEqual({ p1: { author: ME } });
  });

  it("restores the disk runs and drops the op when edited back", () => {
    const once = applyTrackedParagraphEdit(cloneDocxModel(original), original, "p1", "改了", ME);
    const back = applyTrackedParagraphEdit(once, original, "p1", "原文", ME);

    expect(buildDocxChangeSet(original, back).ops).toEqual([]);
    expect(back.trackedEdits).toEqual({});
    const block = back.blocks[0] as Extract<DocxBlock, { kind: "paragraph" }>;
    expect(block.runs).toEqual((original.blocks[0] as typeof block).runs);
  });

  it("recomputes from the disk version on repeated edits (no stacked revisions)", () => {
    const once = applyTrackedParagraphEdit(cloneDocxModel(original), original, "p1", "原文一", ME);
    const twice = applyTrackedParagraphEdit(once, original, "p1", "原文二", ME);
    const block = twice.blocks[0] as Extract<DocxBlock, { kind: "paragraph" }>;

    expect(block.runs.filter((item) => item.revision?.kind === "ins")).toHaveLength(1);
    expect(finalText(block.runs)).toBe("原文二");
    expect(block.text).toBe("原文二");
  });

  it("plain edits carry no tracked field", () => {
    const edited = cloneDocxModel(original);
    edited.blocks[1] = {
      ...(edited.blocks[1] as Extract<DocxBlock, { kind: "paragraph" }>),
      text: "x",
    };
    const ops = buildDocxChangeSet(original, edited).ops;
    expect(ops).toEqual([{ kind: "docx_replace_paragraph_text", paragraph_id: "p2", text: "x" }]);
    expect(hasTrackedOps(ops)).toBe(false);
  });
});
