import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const WPS_SHAPE = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";

/** DrawingML 浮动形状；prst 为预设几何，xfrm 是 a:xfrm 的属性串，ln 是 a:ln 的内容（空串 = 不写 a:ln）。 */
function drawingShape({ prst = "line", xfrm = "", ln = '<a:solidFill><a:srgbClr val="005192"/></a:solidFill>', cy = 0 } = {}) {
  const line = ln === "" ? "" : `<a:ln w="22225">${ln}</a:ln>`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>-3810</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>690245</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="5620385" cy="${cy}"/><wp:wrapNone/><wp:docPr id="4" name="直接连接符 4"/>` +
    `<a:graphic><a:graphicData uri="${WPS_SHAPE}"><wps:wsp><wps:cNvCnPr/><wps:spPr>` +
    `<a:xfrm${xfrm}><a:off x="0" y="0"/><a:ext cx="5620385" cy="${cy}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${line}</wps:spPr>` +
    '<wps:style><a:lnRef idx="1"><a:srgbClr val="4472C4"/></a:lnRef><a:fillRef idx="0"><a:schemeClr val="accent1"/></a:fillRef>' +
    '<a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="tx1"/></a:fontRef></wps:style>' +
    "<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>"
  );
}

const vmlLine = (attrs) =>
  `<w:r><w:pict><v:line id="直接连接符 1" style="position:absolute;left:0;z-index:251659264" ${attrs}/></w:pict></w:r>`;

async function anchorsOf(inner) {
  const result = await inspectDocx({ docx_base64: await buildDocx(`<w:p>${inner}<w:r><w:t>正文</w:t></w:r></w:p>`) });
  return result.blocks[0].anchors ?? [];
}

describe("DrawingML 直线", () => {
  it("prstGeom line 输出 geometry=line，线色线宽取 a:ln，外框按 extent / 定位", async () => {
    const [anchor] = await anchorsOf(drawingShape());
    expect(anchor).toMatchObject({
      kind: "shape",
      wrap: "none",
      geometry: "line",
      widthEmu: 5620385,
      heightEmu: 0,
      horizontal: { relativeFrom: "column", offsetEmu: -3810 },
      vertical: { relativeFrom: "paragraph", offsetEmu: 690245 },
      lineColor: "005192",
      lineWidthEmu: 22225,
    });
    expect(anchor.flipH).toBeUndefined();
    expect(anchor.flipV).toBeUndefined();
  });

  it("直线连接符同样按直线画；a:xfrm 的 flipH / flipV 原样带出", async () => {
    const [anchor] = await anchorsOf(drawingShape({ prst: "straightConnector1", xfrm: ' flipV="1"', cy: 12700 }));
    expect(anchor).toMatchObject({ geometry: "line", flipV: true, heightEmu: 12700 });
    expect(anchor.flipH).toBeUndefined();
  });

  it("没写 a:ln 颜色时按形状样式的 lnRef 取色", async () => {
    const [anchor] = await anchorsOf(drawingShape({ ln: "" }));
    expect(anchor).toMatchObject({ geometry: "line", lineColor: "4472C4" });
  });

  it("其余预设形状（矩形等）仍不输出", async () => {
    expect(await anchorsOf(drawingShape({ prst: "rect" }))).toEqual([]);
  });
});

describe("VML v:line", () => {
  it("外框由 from / to 定：位置取较小端点，宽高取差；缺省黑色 0.75pt、不填充", async () => {
    const [anchor] = await anchorsOf(vmlLine('from="-.75pt,-4.35pt" to="452.6pt,-4.35pt"'));
    expect(anchor).toMatchObject({
      kind: "shape",
      wrap: "none",
      geometry: "line",
      widthEmu: Math.round(453.35 * 12700),
      heightEmu: 0,
      horizontal: { relativeFrom: "column", offsetEmu: Math.round(-0.75 * 12700) },
      vertical: { relativeFrom: "paragraph", offsetEmu: Math.round(-4.35 * 12700) },
      fillColor: "none",
      lineColor: "000000",
      lineWidthEmu: 9525,
    });
  });

  it("strokecolor / strokeweight 生效；终点在起点左下时记 flipV", async () => {
    const [anchor] = await anchorsOf(vmlLine('strokecolor="red" strokeweight="1.5pt" from="0,20pt" to="100pt,0"'));
    expect(anchor).toMatchObject({
      geometry: "line",
      lineColor: "FF0000",
      lineWidthEmu: 19050,
      widthEmu: 1270000,
      heightEmu: 254000,
      vertical: { relativeFrom: "paragraph", offsetEmu: 0 },
      flipV: true,
    });
    expect(anchor.flipH).toBeUndefined();
  });
});
