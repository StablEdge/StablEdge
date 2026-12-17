// 批注只读模型：comments / commentsExtended / commentsIds / people 部件，回复链、已解决、跨段落 / 跨 run 锚点。
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const t = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const comment = (id, author, initials, paragraphs) =>
  `<w:comment w:id="${id}" w:author="${author}" w:initials="${initials}" w:date="2026-03-0${Number(id) + 1}T08:00:00Z">` +
  paragraphs.map(([paraId, text]) => `<w:p w14:paraId="${paraId}" w14:textId="77777777"><w:r><w:annotationRef/></w:r>${t(text)}</w:p>`).join("") +
  "</w:comment>";

const PARTS = {
  "word/comments.xml": [
    comment(0, "Alice", "AL", [
      ["00000001", "First line"],
      ["00000002", "Second line"],
    ]),
    comment(1, "Bob", "B", [["00000003", "Reply"]]),
    comment(2, "Carol &amp; Co", "CC", [["00000004", "Cell note"]]),
    comment(3, "Alice", "AL", [["00000005", "Whole paragraph"]]),
    comment(4, "Dan", "D", [["00000006", "Orphan"]]),
  ].join(""),
  "word/commentsExtended.xml":
    '<w15:commentEx w15:paraId="00000002" w15:done="1"/><w15:commentEx w15:paraId="00000003" w15:paraIdParent="00000002" w15:done="0"/>' +
    '<w15:commentEx w15:paraId="00000004" w15:done="0"/>',
  "word/commentsIds.xml": '<w16cid:commentId w16cid:paraId="00000002" w16cid:durableId="1A2B3C4D"/>',
  "word/people.xml":
    '<w15:person w15:author="Alice"><w15:presenceInfo w15:providerId="AD" w15:userId="S::alice@example.com"/></w15:person>' +
    '<w15:person w15:author="Bob"/>',
};

const CELL = '<w:p><w:commentRangeStart w:id="2"/><w:r><w:t>cell text</w:t></w:r><w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p>';
const BODY = [
  `<w:p>${t("Intro ")}<w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/>${t("start")}<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> bold</w:t></w:r></w:p>`,
  `<w:p>${t("middle ")}${t("end")}<w:commentRangeEnd w:id="0"/><w:commentRangeEnd w:id="1"/>`,
  `<w:r><w:commentReference w:id="0"/></w:r><w:r><w:commentReference w:id="1"/></w:r>${t(" after")}</w:p>`,
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${CELL}</w:tc></w:tr></w:tbl>`,
  `<w:commentRangeStart w:id="3"/><w:p>${t("whole")}</w:p><w:commentRangeEnd w:id="3"/>`,
  `<w:p><w:r><w:commentReference w:id="3"/></w:r></w:p>`,
].join("");

async function inspect(body = BODY, parts = PARTS) {
  return inspectDocx({ docx_base64: await buildDocx(body, "", parts) });
}

const pos = (blockId, paragraphId, runId, offset) => ({ blockId, paragraphId, runId, offset });

describe("comment parts", () => {
  it("reads author / initials / date / paragraphs, reply chain, done and durable id", async () => {
    const { comments } = await inspect();
    const withoutAnchor = (c) => Object.fromEntries(Object.entries(c).filter(([key]) => key !== "anchor"));
    expect(comments.map(withoutAnchor).slice(0, 3)).toEqual([
      {
        id: "0",
        author: "Alice",
        initials: "AL",
        date: "2026-03-01T08:00:00Z",
        text: "First line\nSecond line",
        paragraphs: ["First line", "Second line"],
        done: true,
        paraId: "00000002",
        durableId: "1A2B3C4D",
      },
      {
        id: "1",
        author: "Bob",
        initials: "B",
        date: "2026-03-02T08:00:00Z",
        text: "Reply",
        paragraphs: ["Reply"],
        done: false,
        paraId: "00000003",
        parentId: "0",
      },
      {
        id: "2",
        author: "Carol & Co",
        initials: "CC",
        date: "2026-03-03T08:00:00Z",
        text: "Cell note",
        paragraphs: ["Cell note"],
        done: false,
        paraId: "00000004",
      },
    ]);
  });

  it("reads people.xml", async () => {
    expect((await inspect()).people).toEqual([
      { author: "Alice", providerId: "AD", userId: "S::alice@example.com" },
      { author: "Bob" },
    ]);
  });

  it("comments.xml without the extended parts: not done, no parent", async () => {
    const { comments, people } = await inspect(BODY, { "word/comments.xml": PARTS["word/comments.xml"] });
    expect(comments.every((c) => c.done === false && !("parentId" in c) && !("durableId" in c))).toBe(true);
    expect(people).toBeUndefined();
  });
});

describe("comment anchors", () => {
  it("a range across paragraphs and runs: start / end / reference positions", async () => {
    const { comments } = await inspect();
    expect(comments[0].anchor).toEqual({
      start: pos("p0", "p0", "r1", 6),
      end: pos("p1", "p1", "r1", 10),
      reference: pos("p1", "p1", "r2", 10),
    });
    expect(comments[1].anchor.start).toEqual(comments[0].anchor.start);
  });

  it("runs inside a range carry its comment ids; runs outside carry none", async () => {
    const { blocks } = await inspect();
    expect(blocks[0].runs.map((r) => r.commentIds)).toEqual([undefined, ["0", "1"], ["0", "1"]]);
    expect(blocks[1].runs.map((r) => r.commentIds)).toEqual([["0", "1"], ["0", "1"], undefined, undefined, undefined]);
  });

  it("a comment inside a table cell anchors to the cell paragraph", async () => {
    const { comments, blocks } = await inspect();
    expect(comments[2].anchor).toEqual({
      start: pos("tbl0", "tbl0-r0c0-p0", "r0", 0),
      end: pos("tbl0", "tbl0-r0c0-p0", "r0", 9),
      reference: pos("tbl0", "tbl0-r0c0-p0", "r1", 9),
    });
    expect(blocks[2].rows[0].cells[0].paragraphs[0].runs[0].commentIds).toEqual(["2"]);
  });

  it("body-level range markers snap to the next / previous paragraph; unanchored comments get null", async () => {
    const { comments, blocks } = await inspect();
    expect(comments[3].anchor).toEqual({
      start: pos("p2", "p2", "r0", 0),
      end: pos("p2", "p2", "r0", 5),
      reference: pos("p3", "p3", "r0", 0),
    });
    expect(blocks[3].runs[0].commentIds).toEqual(["3"]);
    expect(comments[4].anchor).toBeNull();
  });

  it("comment markers without comments.xml: run ids only, no comments list", async () => {
    const model = await inspect(BODY, {});
    expect(model.comments).toBeUndefined();
    expect(model.blocks[0].runs[1].commentIds).toEqual(["0", "1"]);
  });
});
