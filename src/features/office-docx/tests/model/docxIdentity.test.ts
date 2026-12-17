import { beforeEach, describe, expect, it } from "vitest";

import type { DocxComment, DocxRevision } from "../../../../generated/commands";
import {
  assignDocxKeys,
  docxKeysFit,
  fromWireId,
  newBlockKey,
  toWireId,
} from "../../model/docxIdentity";
import {
  docxBaselineFor,
  rememberDocxBaseline,
  resetDocxBaselines,
} from "../../model/docxIdentityBaselines";
import { updateDocxParagraph, type DocxModel } from "../../model/docxModel";
import { buildDocxChangeSet } from "../../model/docxRangeSave";

type Block = DocxModel["blocks"][number];

const KEY_RE = /^[A-Za-z0-9_]+$/;

function paragraph(id: string, text: string, paraId?: string): Block {
  return {
    kind: "paragraph",
    id,
    text,
    runs: [],
    numberingText: null,
    style: { align: "left" },
    ...(paraId ? { paraId } : {}),
  };
}

function table(id: string): Block {
  return { kind: "table", id, rows: [] };
}

function model(blocks: Block[], extra: Partial<DocxModel> = {}): DocxModel {
  return {
    page: {
      widthTwips: 12240,
      heightTwips: 15840,
      margin: { topTwips: 1440, rightTwips: 1440, bottomTwips: 1440, leftTwips: 1440 },
      backgroundColor: null,
      defaultFontFamily: null,
      defaultSizeHalfPt: null,
      defaultLineTwips: null,
      defaultLineRule: null,
      docGridLinePitchTwips: null,
    },
    blocks,
    images: [],
    twipsPerInch: 1440,
    sections: [],
    ...extra,
  };
}

const ids = (m: DocxModel) => m.blocks.map((block) => block.id);

describe("assignDocxKeys without hint", () => {
  it("uses w+paraId when present, the positional id otherwise; tables keep tbl<n>", () => {
    const parsed = model([paragraph("p0", "a", "0000ABCD"), paragraph("p1", "b"), table("tbl0")]);
    const keyed = assignDocxKeys(parsed, null);
    expect(ids(keyed)).toEqual(["w0000ABCD", "p1", "tbl0"]);
    expect(ids(keyed).every((key) => KEY_RE.test(key))).toBe(true);
    expect(toWireId(keyed, "w0000ABCD")).toBe("p0");
    expect(fromWireId(keyed, "p0")).toBe("w0000ABCD");
    expect(toWireId(keyed, "nope")).toBeNull();
  });

  it("an old file without paraId keeps keys equal to the positional ids", () => {
    const keyed = assignDocxKeys(model([paragraph("p0", "a"), paragraph("p1", "b")]), null);
    expect(ids(keyed)).toEqual(["p0", "p1"]);
  });

  it("parsing the same bytes twice gives identical keys", () => {
    const parsed = () => model([paragraph("p0", "a", "00000001"), paragraph("p1", "b")]);
    expect(ids(assignDocxKeys(parsed(), null))).toEqual(ids(assignDocxKeys(parsed(), null)));
  });

  it("paraId keys survive a paragraph being deleted in front of them", () => {
    const before = assignDocxKeys(
      model([
        paragraph("p0", "a", "00000001"),
        paragraph("p1", "b", "00000002"),
        paragraph("p2", "c", "00000003"),
      ]),
      null,
    );
    const after = assignDocxKeys(
      model([paragraph("p0", "a", "00000001"), paragraph("p1", "c", "00000003")]),
      null,
    );
    expect(ids(after)).toEqual([ids(before)[0], ids(before)[2]]);
    expect(toWireId(after, "w00000003")).toBe("p1");
  });

  it("translates top-level ids in revisions and comment anchors, nested ids stay", () => {
    const revisions: DocxRevision[] = [
      { key: "rev0", kind: "ins", id: "1", blockId: "p0", paragraphId: "p0" },
      { key: "rev1", kind: "ins", id: "2", blockId: "tbl0", paragraphId: "tbl0-r0c0-p0" },
    ];
    const at = { blockId: "p0", paragraphId: "p0", offset: 0 };
    const comments: DocxComment[] = [{ id: "0", anchor: { start: at, end: at, reference: null } }];
    const keyed = assignDocxKeys(
      model([paragraph("p0", "a", "000000AA"), table("tbl0")], { revisions, comments }),
      null,
    );
    expect(keyed.revisions?.map((r) => [r.blockId, r.paragraphId])).toEqual([
      ["w000000AA", "w000000AA"],
      ["tbl0", "tbl0-r0c0-p0"],
    ]);
    expect(keyed.comments?.[0]?.anchor?.start.paragraphId).toBe("w000000AA");
    expect(keyed.comments?.[0]?.anchor?.reference).toBeNull();
  });
});

describe("assignDocxKeys with hint", () => {
  it("keeps the hint's keys when kinds and texts line up (old file, paragraph deleted then saved)", () => {
    const first = assignDocxKeys(
      model([paragraph("p0", "a"), paragraph("p1", "b"), paragraph("p2", "c")]),
      null,
    );
    // 本地删掉 p1 后保存：保存前的 model 里 c 的 key 仍是 p2；重新解析后 c 的线上 id 变成 p1。
    const local = { ...first, blocks: [first.blocks[0]!, first.blocks[2]!] };
    const reloaded = assignDocxKeys(model([paragraph("p0", "a"), paragraph("p1", "c")]), local);
    expect(ids(reloaded)).toEqual(["p0", "p2"]);
    expect(toWireId(reloaded, "p2")).toBe("p1");
    expect(fromWireId(reloaded, "p1")).toBe("p2");
  });

  it("ties a freshly written paraId back to the local newBlockKey", () => {
    const base = assignDocxKeys(model([paragraph("p0", "a", "00000001")]), null);
    const key = newBlockKey(base);
    const local = { ...base, blocks: [...base.blocks, paragraph(key, "new")] };
    const reloaded = assignDocxKeys(
      model([paragraph("p0", "a", "00000001"), paragraph("p1", "new", "1234ABCD")]),
      local,
    );
    expect(ids(reloaded)).toEqual(["w00000001", key]);
    expect(toWireId(reloaded, key)).toBe("p1");
  });

  it("tables always take the new positional id so nested ids keep their prefix", () => {
    const hint = model([paragraph("p0", "a"), table("tbl3")]);
    expect(ids(assignDocxKeys(model([paragraph("p0", "a"), table("tbl2")]), hint))).toEqual([
      "p0",
      "tbl2",
    ]);
  });

  it("re-issues all keys when anything does not line up", () => {
    const hint = model([paragraph("x1", "a"), paragraph("x2", "b")]);
    expect(
      ids(assignDocxKeys(model([paragraph("p0", "a"), paragraph("p1", "changed")]), hint)),
    ).toEqual(["p0", "p1"]);
    expect(ids(assignDocxKeys(model([paragraph("p0", "a")]), hint))).toEqual(["p0"]);
  });

  it("never hands out duplicate keys: a hint with repeated keys is ignored", () => {
    const hint = model([paragraph("k1", "a"), paragraph("k1", "b")]);
    const keyed = assignDocxKeys(model([paragraph("p0", "a"), paragraph("p1", "b")]), hint);
    expect(ids(keyed)).toEqual(["p0", "p1"]);
    expect(new Set(ids(keyed)).size).toBe(keyed.blocks.length);
  });

  it("a duplicated-paraId file (worker drops paraId) still lines up by text", () => {
    const hint = model([paragraph("k1", "same"), paragraph("k2", "same")]);
    expect(
      ids(assignDocxKeys(model([paragraph("p0", "same"), paragraph("p1", "same")]), hint)),
    ).toEqual(["k1", "k2"]);
  });
});

describe("newBlockKey", () => {
  it("issues n<k> above the largest existing one and satisfies the key charset", () => {
    const m = model([paragraph("p0", "a"), paragraph("n4", "b"), paragraph("n1", "c")]);
    const key = newBlockKey(m);
    expect(key).toBe("n5");
    expect(KEY_RE.test(key)).toBe(true);
    expect(newBlockKey({ ...m, blocks: [...m.blocks, paragraph(key, "d")] })).toBe("n6");
  });
});

describe("docxKeysFit", () => {
  it("accepts local new paragraphs and deletions, rejects keys the new base no longer has", () => {
    const base = assignDocxKeys(
      model([paragraph("p0", "a", "00000001"), paragraph("p1", "b")]),
      null,
    );
    const edited = { ...base, blocks: [base.blocks[0]!, paragraph(newBlockKey(base), "new")] };
    expect(docxKeysFit(base, edited)).toBe(true);
    const reissued = assignDocxKeys(model([paragraph("p0", "a"), paragraph("p1", "b")]), null);
    expect(docxKeysFit(reissued, edited)).toBe(false);
  });
});

describe("toWireId on models that never went through assignDocxKeys", () => {
  it("falls back to key === positional id", () => {
    const m = model([paragraph("p0", "a")]);
    expect(toWireId(m, "p0")).toBe("p0");
    expect(fromWireId(m, "p0")).toBe("p0");
    expect(toWireId(m, "p9")).toBeNull();
  });
});

describe("buildDocxChangeSet sends positional ids", () => {
  it("translates a paraId key back to p<n>", () => {
    const original = assignDocxKeys(
      model([paragraph("p0", "a"), paragraph("p1", "b", "00000002")]),
      null,
    );
    const changeSet = buildDocxChangeSet(original, updateDocxParagraph(original, "w00000002", "B"));
    expect(changeSet.ops).toEqual([
      { kind: "docx_replace_paragraph_text", paragraph_id: "p1", text: "B" },
    ]);
  });
});

describe("docx baselines", () => {
  beforeEach(() => resetDocxBaselines());

  it("remembers the keyed model per file and byte payload (MIME prefix ignored)", () => {
    const keyed = assignDocxKeys(model([paragraph("p0", "a")]), null);
    rememberDocxBaseline("a.docx", "data:application/octet-stream;base64,QUJD", keyed);
    expect(docxBaselineFor("a.docx", "data:x;base64,QUJD")).toBe(keyed);
    expect(docxBaselineFor("b.docx", "data:x;base64,QUJD")).toBeNull();
    expect(docxBaselineFor("a.docx", "data:x;base64,REVG")).toBeNull();
  });
});
