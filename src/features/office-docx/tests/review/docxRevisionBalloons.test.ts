import { describe, expect, it } from "vitest";

import type {
  DocxBlock,
  DocxFormatChange,
  DocxRun,
  DocxTableCell,
  DocxTableRow,
} from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import type { DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { balloonAnchorSourceOf, blocksForView } from "../../ui/review/docxReviewVisibility";
import { buildRevisionBalloons, DOCX_BALLOON_KIND } from "../../ui/review/docxRevisionBalloons";
import { paragraph, rev, run } from "../__fixtures__/docxReviewFixtures";

const { FINAL } = DOCX_REVIEW_VIEW;

type TableModel = Extract<DocxBlock, { kind: "table" }>;

const deletedRun = (id: string, text: string, author = "张三") =>
  run(id, "", { revision: rev("del", author), deletedText: text });

function cell(id: string, paragraphs: DocxParagraphModel[]): DocxTableCell {
  return { id, text: paragraphs.map((item) => item.text).join(""), paragraphs };
}

function row(id: string, cells: DocxTableCell[], extra: Partial<DocxTableRow> = {}): DocxTableRow {
  return { id, cells, ...extra };
}

function table(id: string, rows: DocxTableRow[]): TableModel {
  return { kind: "table", id, rows };
}

function formatChange(properties: string[], author = "王五"): DocxFormatChange {
  return { id: "fmt-1", author, changes: properties.map((property) => ({ property })) };
}

function paragraphsOf(blocks: readonly DocxBlock[]): DocxParagraphModel[] {
  return blocks.flatMap((block) =>
    block.kind === "paragraph"
      ? [block]
      : block.rows.flatMap((item) => item.cells.flatMap((c) => paragraphsOf(c.paragraphs ?? []))),
  );
}

/** 气泡模式的正文 + 气泡；anchors：气泡 id → 定位点所在的「段落 id:run id」（正文里实际排的那个 run）。 */
function build(blocks: DocxBlock[]) {
  const view = blocksForView(blocks, FINAL, true);
  const balloons = buildRevisionBalloons(blocks, view);
  const anchors = new Map<string, string>();
  for (const block of paragraphsOf(view)) {
    for (const item of block.runs) {
      const ids = balloons.anchorIds.get(balloonAnchorSourceOf(item));
      for (const id of ids?.split(" ") ?? []) anchors.set(id, `${block.id}:${item.id}`);
    }
  }
  return { view, list: balloons.list, anchors };
}

describe("buildRevisionBalloons 删除", () => {
  it("行内删除：一个气泡，定位在被删 run 原来的位置，带可接受 / 拒绝的修订 id", () => {
    const { list, anchors } = build([
      paragraph("p1", [run("r0", "甲"), deletedRun("r1", "旧"), run("r2", "乙")]),
    ]);
    expect(list).toEqual([
      {
        id: "rb0",
        kind: DOCX_BALLOON_KIND.DELETION,
        author: "张三",
        text: "旧",
        properties: [],
        revisionId: "del-1",
        paragraphId: "p1",
      },
    ]);
    expect(anchors.get("rb0")).toBe("p1:r1");
  });

  it("同一作者挨着的删除并成一个；遇到留下来的文字、换了作者就断开", () => {
    const { list } = build([
      paragraph("p1", [
        deletedRun("r0", "一"),
        deletedRun("r1", "二"),
        run("r2", "留"),
        deletedRun("r3", "三"),
        deletedRun("r4", "四", "王五"),
      ]),
    ]);
    expect(list.map((item) => [item.author, item.text])).toEqual([
      ["张三", "一二"],
      ["张三", "三"],
      ["王五", "四"],
    ]);
  });

  it("移出的文字单独成一类气泡", () => {
    const { list } = build([
      paragraph("p1", [
        run("r0", "甲"),
        run("r1", "", { revision: rev("moveFrom"), deletedText: "移走" }),
      ]),
    ]);
    expect(list.map((item) => [item.kind, item.text])).toEqual([
      [DOCX_BALLOON_KIND.MOVE_FROM, "移走"],
    ]);
  });

  it("整段删掉（文字和段落标记）：接到后段，气泡定位在后段开头的零宽 run 上，零宽 run 不带修订", () => {
    const first = paragraph("p1", [deletedRun("r0", "甲段全删")], { markRevision: rev("del") });
    const second = paragraph("p2", [run("r0", "乙")]);
    const { view, list, anchors } = build([first, second]);

    expect(view).toHaveLength(1);
    const joined = view[0] as DocxParagraphModel;
    expect(joined.id).toBe("p2");
    expect(joined.runs.map((item) => [item.id, item.text])).toEqual([
      ["p1/r0", ""],
      ["p1/mark", ""],
      ["r0", "乙"],
    ]);
    // 整段都不在了：接过去的那一行本身没有改动，不画变更竖线。
    expect(joined.runs[0].revision ?? null).toBeNull();
    expect(joined.runs[1].revision ?? null).toBeNull();
    // 文字和段落标记是同一处删除：一个气泡，末尾的换行不留。
    expect(list.map((item) => item.text)).toEqual(["甲段全删"]);
    expect(anchors.get("rb0")).toBe("p2:p1/r0");
  });

  it("只删段落标记：出一个没有文字、不能单独接受 / 拒绝的气泡，定位在两段相接处，那一行算有改动", () => {
    const first = paragraph("p1", [run("r0", "甲")], { markRevision: rev("del") });
    const second = paragraph("p2", [run("r0", "乙")]);
    const { view, list, anchors } = build([first, second]);

    const joined = view[0] as DocxParagraphModel;
    expect(joined.runs.map((item) => item.id)).toEqual(["p1/r0", "p1/mark", "r0"]);
    expect(joined.runs[1].revision?.kind).toBe("del");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ text: "", revisionId: null, paragraphId: null });
    expect(anchors.get("rb0")).toBe("p2:p1/mark");
  });

  it("没有接段的文档：正文就是原数组（不重排）", () => {
    const blocks = [paragraph("p1", [run("r0", "甲"), deletedRun("r1", "旧")])];
    expect(blocksForView(blocks, FINAL, true)).toBe(blocks);
  });
});

describe("buildRevisionBalloons 表格", () => {
  const keep = (id: string) => row(id, [cell(`${id}c0`, [paragraph(`${id}p0`, [run("r0", id)])])]);
  const deletedCell = (id: string, text: string) =>
    cell(id, [paragraph(`${id}p`, [deletedRun("r0", text)], { markRevision: rev("del") })]);

  it("单元格的文字和段落标记全删的行不排；一行一个气泡、各格分行，定位在后面第一段文字开头", () => {
    const removed = row("x", [deletedCell("xc0", "改甲"), deletedCell("xc1", "改乙")]);
    const { view, list, anchors } = build([table("t1", [keep("a"), removed, keep("b")])]);

    expect((view[0] as TableModel).rows.map((item) => item.id)).toEqual(["a", "b"]);
    expect(list.map((item) => item.text)).toEqual(["改甲\n改乙"]);
    expect(anchors.get("rb0")).toBe("bp0:r0");
  });

  it("只有行本身带删除修订（单元格的段落标记还在）：行留着，每格各出一个气泡", () => {
    const struck = row(
      "x",
      [
        cell("xc0", [paragraph("xp0", [deletedRun("r0", "改甲")])]),
        cell("xc1", [paragraph("xp1", [deletedRun("r0", "改乙")])]),
      ],
      { revision: rev("del") },
    );
    const { view, list, anchors } = build([table("t1", [keep("a"), struck, keep("b")])]);

    expect((view[0] as TableModel).rows.map((item) => item.id)).toEqual(["a", "x", "b"]);
    expect(list.map((item) => item.text)).toEqual(["改甲", "改乙"]);
    expect([anchors.get("rb0"), anchors.get("rb1")]).toEqual(["xp0:r0", "xp1:r0"]);
    // 不带定位点的最终状态照旧不排这一行。
    const plain = blocksForView([table("t1", [keep("a"), struck, keep("b")])], FINAL);
    expect((plain[0] as TableModel).rows.map((item) => item.id)).toEqual(["a", "b"]);
  });
});

describe("buildRevisionBalloons 格式修订", () => {
  const formatted = (
    id: string,
    text: string,
    properties: string[],
    extra: Partial<DocxRun> = {},
  ) => run(id, text, { formatChange: formatChange(properties), ...extra });

  it("挨着的、作者和属性都一样的并成一个；同一种属性的两个 OOXML 名只列一次", () => {
    const { list, anchors } = build([
      paragraph("p1", [
        run("r0", "甲"),
        formatted("r1", "粗", ["b", "bCs"]),
        formatted("r2", "体", ["b", "bCs"]),
        formatted("r3", "斜", ["i"]),
      ]),
    ]);
    expect(list.map((item) => [item.kind, item.author, item.properties])).toEqual([
      [DOCX_BALLOON_KIND.FORMAT, "王五", ["office.docx.review.formatProperty.bold"]],
      [DOCX_BALLOON_KIND.FORMAT, "王五", ["office.docx.review.formatProperty.italic"]],
    ]);
    expect([anchors.get("rb0"), anchors.get("rb1")]).toEqual(["p1:r1", "p1:r3"]);
    expect(list.every((item) => item.revisionId === null && item.text === "")).toBe(true);
  });

  it("认不出的属性不列（气泡只有标题）", () => {
    const { list } = build([paragraph("p1", [formatted("r0", "甲", ["someFutureProperty"])])]);
    expect(list.map((item) => item.properties)).toEqual([[]]);
  });

  it("段落属性修订出一个气泡；整段都不在最终状态里的不出，被删文字上的格式修订也不出", () => {
    const kept = paragraph("p1", [run("r0", "甲")], { formatChange: formatChange(["jc"]) });
    const gone = paragraph(
      "p2",
      [deletedRun("r0", "删"), { ...deletedRun("r1", "掉"), formatChange: formatChange(["b"]) }],
      { markRevision: rev("del"), formatChange: formatChange(["pStyle"]) },
    );
    const { list } = build([kept, gone, paragraph("p3", [run("r0", "乙")])]);

    expect(list.map((item) => [item.kind, item.properties, item.text])).toEqual([
      [DOCX_BALLOON_KIND.FORMAT, ["office.docx.review.formatProperty.align"], ""],
      [DOCX_BALLOON_KIND.DELETION, [], "删掉"],
    ]);
  });
});
