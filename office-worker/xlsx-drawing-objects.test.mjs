import { describe, expect, it } from "vitest";

import { parseDrawingObjects } from "./xlsx-drawing-objects.mjs";
import { childElements, colorOf, readThemeColors } from "./xlsx-drawing-shape.mjs";

const NS =
  'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const FROM = "<xdr:from><xdr:col>1</xdr:col><xdr:colOff>10</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>20</xdr:rowOff></xdr:from>";
const TO = "<xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>";
const DRAWING_PATH = "xl/drawings/drawing1.xml";

const wsDr = (anchors) => `<?xml version="1.0"?><xdr:wsDr ${NS}>${anchors}</xdr:wsDr>`;
const pic = (id, blip) =>
  `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="P${id}" descr="d"/><xdr:cNvPicPr/></xdr:nvPicPr>` +
  `<xdr:blipFill>${blip}</xdr:blipFill><xdr:spPr/></xdr:pic>`;
const shape = (id, off) =>
  `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${id}" name="S${id}"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr>` +
  `<a:xfrm><a:off x="${off}" y="0"/><a:ext cx="100" cy="50"/></a:xfrm><a:prstGeom prst="ellipse"/>` +
  `<a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></xdr:spPr></xdr:sp>`;

function env(rels = {}, charts = {}) {
  return {
    drawingPath: DRAWING_PATH,
    theme: readThemeColors('<a:clrScheme><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme>'),
    rel: (id) => rels[id] ?? null,
    chartOf: (path) => charts[path] ?? null,
  };
}

describe("parseDrawingObjects", () => {
  it("reads a two-cell picture with id, anchor, crop and alt text", () => {
    const xml = wsDr(
      `<xdr:twoCellAnchor editAs="oneCell">${FROM}${TO}` +
        pic(4, '<a:blip r:embed="rId1"/><a:srcRect l="25000" b="50000"/>') +
        "<xdr:clientData/></xdr:twoCellAnchor>",
    );
    const [object] = parseDrawingObjects(xml, env({ rId1: { path: "xl/media/image1.png", external: false } }));
    expect(object).toMatchObject({
      id: `${DRAWING_PATH}#4`,
      kind: "picture",
      altText: "d",
      z: 0,
      anchor: {
        type: "twoCell",
        editAs: "oneCell",
        from: { col: 1, colOffEmu: 10, row: 2, rowOffEmu: 20 },
        to: { col: 3, colOffEmu: 0, row: 5, rowOffEmu: 0 },
        ext: null,
        pos: null,
      },
      picture: { mediaId: "xl/media/image1.png", crop: { l: 0.25, t: 0, r: 0, b: 0.5 } },
    });
  });

  it("marks vector and external images as unsupported placeholders", () => {
    const xml = wsDr(
      `<xdr:twoCellAnchor>${FROM}${TO}${pic(5, '<a:blip r:embed="rId1"/>')}</xdr:twoCellAnchor>` +
        `<xdr:twoCellAnchor>${FROM}${TO}${pic(6, '<a:blip r:link="rId2"/>')}</xdr:twoCellAnchor>`,
    );
    const objects = parseDrawingObjects(xml, env({ rId1: { path: "xl/media/image1.emf", external: false } }));
    expect(objects.map((o) => [o.kind, o.unsupported?.what, o.z])).toEqual([
      ["unsupported", "emf", 0],
      ["unsupported", "externalImage", 1],
    ]);
  });

  it("expands groups with absolute child anchors in the group's child space", () => {
    const xml = wsDr(
      `<xdr:oneCellAnchor>${FROM}<xdr:ext cx="300" cy="200"/><xdr:grpSp>` +
        '<xdr:nvGrpSpPr><xdr:cNvPr id="9" name="G"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr>' +
        '<xdr:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="300" cy="200"/><a:chOff x="0" y="0"/><a:chExt cx="600" cy="400"/></a:xfrm></xdr:grpSpPr>' +
        `${shape(10, 0)}${shape(11, 200)}</xdr:grpSp></xdr:oneCellAnchor>`,
    );
    const [group] = parseDrawingObjects(xml, env());
    expect(group.kind).toBe("group");
    expect(group.anchor).toMatchObject({ type: "oneCell", ext: { cx: 300, cy: 200 }, to: null });
    expect(group.group).toEqual({ chOff: { x: 0, y: 0 }, chExt: { cx: 600, cy: 400 } });
    expect(group.children.map((c) => [c.id, c.z, c.anchor.type, c.anchor.pos, c.shape.fill])).toEqual([
      [`${DRAWING_PATH}#10`, 0, "absolute", { x: 0, y: 0 }, "#FF0000"],
      [`${DRAWING_PATH}#11`, 1, "absolute", { x: 200, y: 0 }, "#FF0000"],
    ]);
  });

  it("uses chartOf for charts and a placeholder when the chart cannot be read", () => {
    const frame = (id) =>
      `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="C"/></xdr:nvGraphicFramePr><xdr:xfrm/>` +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
      `<c:chart xmlns:c="c" r:id="rId${id}"/></a:graphicData></a:graphic></xdr:graphicFrame>`;
    const xml = wsDr(
      `<xdr:twoCellAnchor>${FROM}${TO}${frame(1)}</xdr:twoCellAnchor>` +
        `<xdr:twoCellAnchor>${FROM}${TO}${frame(2)}</xdr:twoCellAnchor>`,
    );
    const data = { kind: "bar", title: null, categories: [], series: [] };
    const objects = parseDrawingObjects(
      xml,
      env({ rId1: { path: "xl/charts/chart1.xml", external: false } }, { "xl/charts/chart1.xml": data }),
    );
    expect(objects.map((o) => o.chart)).toEqual([data, { unsupportedKind: "unknown", title: null }]);
  });

  it("skips anchors without an object id and returns [] for non-drawing XML", () => {
    const xml = wsDr(`<xdr:twoCellAnchor>${FROM}${TO}<xdr:sp><xdr:nvSpPr/></xdr:sp></xdr:twoCellAnchor>`);
    expect(parseDrawingObjects(xml, env())).toEqual([]);
    expect(parseDrawingObjects("<root/>", env())).toEqual([]);
  });
});

describe("drawing helpers", () => {
  it("walks nested children without swallowing same-name descendants", () => {
    const children = childElements("<g><g><x/></g></g><y a='1'/>");
    expect(children.map((c) => [c.name, c.inner])).toEqual([
      ["g", "<g><x/></g>"],
      ["y", ""],
    ]);
  });

  it("resolves srgb, sys and scheme colors", () => {
    const theme = new Map([["accent1", "#4472C4"]]);
    expect(colorOf('<a:srgbClr val="00b050"/>', theme)).toBe("#00B050");
    expect(colorOf('<a:sysClr val="window" lastClr="FFFFFF"/>', theme)).toBe("#FFFFFF");
    expect(colorOf('<a:schemeClr val="accent1"/>', theme)).toBe("#4472C4");
    expect(colorOf('<a:prstClr val="red"/>', theme)).toBeNull();
  });
});
