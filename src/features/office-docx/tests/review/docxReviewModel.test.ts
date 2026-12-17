import { describe, expect, it } from "vitest";

import type { DocxBlock } from "../../../../generated/commands";
import { DOCX_CHANGED_LINES, DOCX_REVIEW_AUTHOR_COLORS, DOCX_REVIEW_VIEW } from "../../constants";
import { threadAnchorRuns } from "../../ui/review/docxCommentAnchors";
import {
  anchoredParagraphIdsOf,
  buildCommentThreads,
  createAuthorColorOf,
  formatCommentDate,
  hasReviewContent,
  paragraphChangedAttr,
  paragraphHasReviewMarks,
  paragraphHasVisibleText,
  reviewAuthorsOf,
  runReviewDisplay,
  threadIdByComment,
} from "../../ui/review/docxReviewModel";
import { comment, paragraph, rev, run } from "../__fixtures__/docxReviewFixtures";

describe("runReviewDisplay", () => {
  const inserted = run("r1", "新", { revision: rev("ins") });
  const deleted = run("r2", "", { revision: rev("del"), deletedText: "旧" });
  const insertedThenDeleted = run("r3", "", {
    revision: rev("del"),
    parentRevision: rev("ins"),
    deletedText: "临时",
  });

  it("markup decorates insertions and shows deleted text", () => {
    expect(runReviewDisplay(inserted, DOCX_REVIEW_VIEW.MARKUP)).toMatchObject({
      text: "新",
      insertion: { kind: "ins" },
      deletedText: null,
    });
    expect(runReviewDisplay(deleted, DOCX_REVIEW_VIEW.MARKUP)).toMatchObject({
      text: "",
      deletedText: "旧",
      deletion: { kind: "del" },
    });
    expect(runReviewDisplay(insertedThenDeleted, DOCX_REVIEW_VIEW.MARKUP)).toMatchObject({
      insertion: { kind: "ins" },
      deletion: { kind: "del" },
      deletedText: "临时",
    });
  });

  it("final shows inserted text plainly and drops deleted text", () => {
    expect(runReviewDisplay(inserted, DOCX_REVIEW_VIEW.FINAL)).toEqual({
      text: "新",
      insertion: null,
      deletedText: null,
      deletion: null,
    });
    expect(runReviewDisplay(deleted, DOCX_REVIEW_VIEW.FINAL).deletedText).toBeNull();
  });

  it("original hides any insertion layer and shows deleted text plainly", () => {
    expect(runReviewDisplay(inserted, DOCX_REVIEW_VIEW.ORIGINAL).text).toBe("");
    expect(runReviewDisplay(deleted, DOCX_REVIEW_VIEW.ORIGINAL)).toEqual({
      text: "",
      insertion: null,
      deletedText: "旧",
      deletion: null,
    });
    expect(runReviewDisplay(insertedThenDeleted, DOCX_REVIEW_VIEW.ORIGINAL).deletedText).toBeNull();
  });

  it("reports whether a paragraph has visible text in a view", () => {
    expect(paragraphHasVisibleText([deleted], DOCX_REVIEW_VIEW.MARKUP)).toBe(true);
    expect(paragraphHasVisibleText([deleted], DOCX_REVIEW_VIEW.FINAL)).toBe(false);
    expect(paragraphHasVisibleText([inserted], DOCX_REVIEW_VIEW.ORIGINAL)).toBe(false);
  });
});

describe("author colors", () => {
  it("assigns palette colors by people order and hashes unknown authors stably", () => {
    const colorOf = createAuthorColorOf([{ author: "甲" }, { author: "乙" }]);
    expect(colorOf("甲")).toBe(DOCX_REVIEW_AUTHOR_COLORS[0]);
    expect(colorOf("乙")).toBe(DOCX_REVIEW_AUTHOR_COLORS[1]);
    const other = createAuthorColorOf(null);
    expect(other("外部作者")).toBe(createAuthorColorOf(undefined)("外部作者"));
    expect(DOCX_REVIEW_AUTHOR_COLORS).toContain(other(undefined));
  });

  it("hands out palette colors in order of first appearance, people first", () => {
    const authors = reviewAuthorsOf({
      revisions: [
        { key: "k1", kind: "ins", id: "1", author: "丙" },
        { key: "k2", kind: "del", id: "2", author: "甲" },
        { key: "k3", kind: "ins", id: "3", author: "丙" },
      ],
      comments: [comment("c1", { author: "丁" }), comment("c2", { author: "丙" })],
    });
    expect(authors).toEqual(["丙", "甲", "丙", "丁", "丙"]);

    const colorOf = createAuthorColorOf([{ author: "甲" }], authors);
    expect(["甲", "丙", "丁"].map(colorOf)).toEqual(DOCX_REVIEW_AUTHOR_COLORS.slice(0, 3));
    // 没有 people.xml 时纯按出现顺序：三位作者三种颜色，不靠哈希碰运气。
    const withoutPeople = createAuthorColorOf(null, authors);
    expect(["丙", "甲", "丁"].map(withoutPeople)).toEqual(DOCX_REVIEW_AUTHOR_COLORS.slice(0, 3));
  });
});

describe("comment threads", () => {
  const comments = [
    comment("c1", { done: true }),
    comment("c2", { parentId: "c1" }),
    comment("c3"),
    comment("c4", { parentId: "c2" }),
    comment("c5", { parentId: "missing" }),
  ];

  it("groups replies (including replies to replies) under their root in document order", () => {
    const threads = buildCommentThreads(comments);
    expect(threads.map((thread) => thread.id)).toEqual(["c1", "c3", "c5"]);
    expect(threads[0]!.replies.map((reply) => reply.id)).toEqual(["c2", "c4"]);
    expect(threads[0]!.resolved).toBe(true);
    expect(threads[1]!.resolved).toBe(false);
  });

  it("survives parent cycles", () => {
    const threads = buildCommentThreads([
      comment("a", { parentId: "b" }),
      comment("b", { parentId: "a" }),
    ]);
    expect(threads.length).toBeLessThanOrEqual(2);
  });

  it("maps comments to threads and picks the first anchor run of the thread", () => {
    const threads = buildCommentThreads(comments);
    const blocks: DocxBlock[] = [
      paragraph("p1", [run("r1", "甲"), run("r2", "乙", { commentIds: ["c4"] })]),
      // run id 只在段内唯一：第二段也有 r2，锚点要带上段落 id 才分得开。
      paragraph("p2", [run("r1", "丙"), run("r2", "丁", { commentIds: ["c3"] })]),
    ];
    expect(threadIdByComment(threads).get("c4")).toBe("c1");
    const anchors = threadAnchorRuns(threads, blocks);
    expect(anchors.get("c1")).toEqual({ paragraphId: "p1", runId: "r2" });
    expect(anchors.get("c3")).toEqual({ paragraphId: "p2", runId: "r2" });
    expect(anchors.has("c5")).toBe(false);
  });
});

describe("edit locks", () => {
  it("locks paragraphs with revisions or comment anchors only", () => {
    const anchored = anchoredParagraphIdsOf([comment("c1")]);
    expect(paragraphHasReviewMarks(paragraph("p9", [run("r", "普通")]), anchored)).toBe(false);
    expect(paragraphHasReviewMarks(paragraph("p1", [run("r", "锚点")]), anchored)).toBe(true);
    const formatted = paragraph("p2", [run("r", "x", { formatChange: { id: "f1" } })]);
    expect(paragraphHasReviewMarks(formatted, anchored)).toBe(true);
    const mark = paragraph("p3", [run("r", "x")], { markRevision: rev("ins") });
    expect(paragraphHasReviewMarks(mark, anchored)).toBe(true);
  });

  it("marks changed lines for content revisions and the whole paragraph for property changes", () => {
    expect(paragraphChangedAttr(paragraph("p9", [run("r", "普通")]))).toBeUndefined();
    const inserted = paragraph("p1", [run("r", "新", { revision: rev("ins") })]);
    expect(paragraphChangedAttr(inserted)).toBe(DOCX_CHANGED_LINES);
    const mark = paragraph("p3", [run("r", "x")], { markRevision: rev("del") });
    expect(paragraphChangedAttr(mark)).toBe(DOCX_CHANGED_LINES);
    const reformatted = paragraph("p4", [run("r", "x", { revision: rev("ins") })], {
      formatChange: { id: "f1" },
    });
    expect(paragraphChangedAttr(reformatted)).toBe("");
  });

  it("detects documents with review content", () => {
    expect(hasReviewContent({})).toBe(false);
    expect(hasReviewContent({ comments: [], revisions: null })).toBe(false);
    expect(hasReviewContent({ comments: [comment("c1")] })).toBe(true);
  });

  it("formats comment dates and ignores invalid ones", () => {
    expect(formatCommentDate(null, "zh-CN")).toBeNull();
    expect(formatCommentDate("不是日期", "zh-CN")).toBeNull();
    expect(formatCommentDate("2026-11-02T09:30:00Z", "en-US")).toMatch(/2026|26/);
  });
});
