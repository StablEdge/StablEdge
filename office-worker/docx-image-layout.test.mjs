import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const IMAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const RELS =
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rIdImg1" Type="${IMAGE_REL}" Target="media/image1.png"/>` +
  `<Relationship Id="rIdImg2" Type="${IMAGE_REL}" Target="media/image2.emf"/>` +
  "</Relationships>";
const PARTS = { "word/_rels/document.xml.rels": RELS, "word/media/image1.png": PNG, "word/media/image2.emf": PNG };

const pic = (rel) =>
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${rel}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>`;

const inlineImage = (rel, cx, cy) =>
  `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Picture 1"/>${pic(rel)}</wp:inline></w:drawing></w:r>`;

function anchoredImage(rel, wrap, { behindDoc = 0, h = "column", v = "paragraph", y = 0 } = {}) {
  return (
    `<w:r><w:drawing><wp:anchor distT="12700" distB="25400" distL="0" distR="0" simplePos="0" relativeHeight="2" behindDoc="${behindDoc}" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${h}"><wp:align>center</wp:align></wp:positionH>` +
    `<wp:positionV relativeFrom="${v}"><wp:posOffset>${y}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="1905000" cy="952500"/>${wrap}<wp:docPr id="2" name="Picture 2"/>${pic(rel)}</wp:anchor></w:drawing></w:r>`
  );
}

async function inspect(body) {
  return inspectDocx({ docx_base64: await buildDocx(body, "", PARTS) });
}

describe("内嵌图片是 run 级元素", () => {
  it("wp:inline 挂在所在 run 上，尺寸取 extent；不再出现在锚定对象里", async () => {
    const body = `<w:p><w:r><w:t>前</w:t></w:r>${inlineImage("rIdImg1", 952500, 476250)}<w:r><w:t>后</w:t></w:r></w:p>`;
    const result = await inspect(body);
    const [p0] = result.blocks;
    expect(p0.text).toBe("前后");
    expect(p0.runs.map((r) => r.images ?? null)).toEqual([
      null,
      [{ relationshipId: "rIdImg1", widthEmu: 952500, heightEmu: 476250 }],
      null,
    ]);
    expect(p0.anchors).toBeUndefined();
    expect(result.images.map((i) => [i.relationshipId, i.path, i.mime, i.drawable])).toEqual([
      ["rIdImg1", "word/media/image1.png", "image/png", true],
    ]);
  });

  it("非绝对定位的 VML 图片同样是内嵌图片，尺寸按 style", async () => {
    const vml = `<w:r><w:pict><v:shape style="width:75pt;height:37.5pt"><v:imagedata r:id="rIdImg1" o:title=""/></v:shape></w:pict></w:r>`;
    const [p0] = (await inspect(`<w:p>${vml}</w:p>`)).blocks;
    expect(p0.runs[0].images).toEqual([{ relationshipId: "rIdImg1", widthEmu: 952500, heightEmu: 476250 }]);
  });

  it("嵌入 OLE 对象（w:object）按其 VML 预览图画内嵌图片", async () => {
    const ole =
      `<w:r><w:object w:dxaOrig="1500" w:dyaOrig="750"><v:shapetype id="_x0000_t75" coordsize="21600,21600"/>` +
      `<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:75pt;height:37.5pt" o:ole=""><v:imagedata r:id="rIdImg1" o:title=""/></v:shape>` +
      `<o:OLEObject Type="Embed" ProgID="Visio.Drawing.15" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1"/></w:object></w:r>`;
    const result = await inspect(`<w:p>${ole}</w:p>`);
    expect(result.blocks[0].runs[0].images).toEqual([{ relationshipId: "rIdImg1", widthEmu: 952500, heightEmu: 476250 }]);
    expect(result.images.map((i) => i.relationshipId)).toEqual(["rIdImg1"]);
  });
});

describe("浮动图片是段落的锚定对象", () => {
  it("环绕方式、衬于文字下方、定位与图片关系", async () => {
    const body =
      `<w:p>${anchoredImage("rIdImg1", "<wp:wrapTopAndBottom/>", { y: 63500 })}` +
      `${anchoredImage("rIdImg2", "<wp:wrapNone/>", { behindDoc: 1, h: "page", v: "page" })}</w:p>`;
    const result = await inspect(body);
    const [p0] = result.blocks;
    expect(p0.runs.every((r) => !r.images)).toBe(true);
    expect(p0.anchors.map((a) => [a.id, a.kind, a.wrap, a.behindDoc, a.relationshipId])).toEqual([
      ["p0-a0", "image", "topAndBottom", false, "rIdImg1"],
      ["p0-a1", "image", "none", true, "rIdImg2"],
    ]);
    expect(p0.anchors[0]).toMatchObject({
      widthEmu: 1905000,
      heightEmu: 952500,
      horizontal: { relativeFrom: "column", offsetEmu: null, align: "center" },
      vertical: { relativeFrom: "paragraph", offsetEmu: 63500, align: null },
      distEmu: { top: 12700, bottom: 25400, left: 0, right: 0 },
      insetsEmu: null,
      blocks: [],
    });
    // EMF 内容（这里是 PNG 字节）按魔数判定，扩展名不算数。
    expect(result.images.map((i) => i.mime)).toEqual(["image/png", "image/png"]);
  });

  it("绝对定位的 VML 图片：没有 w10:wrap 时按不占位（none）", async () => {
    const vml =
      `<w:r><w:pict><v:shape style="position:absolute;margin-left:10pt;margin-top:20pt;width:100pt;height:50pt;z-index:-1;mso-position-horizontal-relative:page;mso-position-vertical-relative:page">` +
      `<v:imagedata r:id="rIdImg1"/></v:shape></w:pict></w:r>`;
    const [p0] = (await inspect(`<w:p>${vml}<w:r><w:t>字</w:t></w:r></w:p>`)).blocks;
    expect(p0.anchors[0]).toMatchObject({
      kind: "image",
      wrap: "none",
      behindDoc: true,
      relationshipId: "rIdImg1",
      widthEmu: 1270000,
      horizontal: { relativeFrom: "page", offsetEmu: 127000 },
      vertical: { relativeFrom: "page", offsetEmu: 254000 },
    });
  });
});
