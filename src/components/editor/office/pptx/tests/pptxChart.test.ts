//@vitest-environment jsdom
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { parseCharts } from "../model/pptxChart";
import type { PptxTheme } from "../model/pptxTheme";

const THEME: PptxTheme = {
  colors: {
    dk1: "#000000",
    lt1: "#ffffff",
    accent1: "#1111aa",
    accent2: "#22aa22",
    accent3: "#aa2222",
  },
  majorLatin: null,
  minorLatin: null,
};

const SLIDE_PART = "ppt/slides/slide1.xml";

function slideXml(): string {
  return `<?xml version="1.0"?>
<p:sld xmlns:p="urn:p" xmlns:a="urn:a" xmlns:c="urn:c" xmlns:r="urn:r">
  <p:graphicFrame>
    <p:nvGraphicFramePr><p:cNvPr id="42" name="Chart 1"/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="100" y="200"/><a:ext cx="3000" cy="4000"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
      <c:chart r:id="rId1"/>
    </a:graphicData></a:graphic>
  </p:graphicFrame>
</p:sld>`;
}

function relsXml(target: string): string {
  return `<?xml version="1.0"?>
<Relationships xmlns="urn:rel">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="${target}"/>
</Relationships>`;
}

function pieChartXml(): string {
  return `<?xml version="1.0"?>
<c:chartSpace xmlns:c="urn:c" xmlns:a="urn:a">
  <c:chart>
    <c:plotArea>
      <c:pieChart>
        <c:ser>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>占比</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:dPt><c:idx val="0"/><c:spPr><a:solidFill><a:srgbClr val="E67E22"/></a:solidFill></c:spPr></c:dPt>
          <c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:srgbClr val="27AE60"/></a:solidFill></c:spPr></c:dPt>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt>
          </c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>30</c:v></c:pt><c:pt idx="1"><c:v>70</c:v></c:pt>
          </c:numCache></c:numRef></c:val>
        </c:ser>
        <c:dLbls><c:showVal val="0"/><c:showPercent val="1"/></c:dLbls>
      </c:pieChart>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
</c:chartSpace>`;
}

function barChartXml(): string {
  return `<?xml version="1.0"?>
<c:chartSpace xmlns:c="urn:c" xmlns:a="urn:a">
  <c:chart>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="bar"/>
        <c:ser>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>S1</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:srgbClr val="123456"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt>
          </c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>9</c:v></c:pt>
          </c:numCache></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>S2</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt>
          </c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/>
            <c:pt idx="0"><c:v>3</c:v></c:pt><c:pt idx="1"><c:v>7</c:v></c:pt>
          </c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;
}

async function run(chartXml: string, target = "../charts/chart1.xml") {
  const zip = new JSZip();
  zip.file(SLIDE_PART, slideXml());
  zip.file("ppt/slides/_rels/slide1.xml.rels", relsXml(target));
  if (chartXml) zip.file("ppt/charts/chart1.xml", chartXml);
  return parseCharts(zip, slideXml(), SLIDE_PART, THEME);
}

describe("parseCharts", () => {
  it("解析饼图：类别/值/dPt 颜色/图例/百分比标签 + frame 几何", async () => {
    const [chart] = await run(pieChartXml());
    expect(chart.kind).toBe("pie");
    expect(chart.shapeId).toBe("42");
    expect(chart.xEmu).toBe(100);
    expect(chart.cyEmu).toBe(4000);
    expect(chart.categories).toEqual(["A", "B"]);
    expect(chart.series).toHaveLength(1);
    expect(chart.series[0].points.map((p) => p.value)).toEqual([30, 70]);
    expect(chart.series[0].points.map((p) => p.colorHex)).toEqual(["#e67e22", "#27ae60"]);
    expect(chart.legendPos).toBe("b");
    expect(chart.showPercent).toBe(true);
    expect(chart.showValue).toBe(false);
    // 无显式 c:title → 不再用系列名做自动标题（与目标渲染器对齐）
    expect(chart.title).toBeNull();
    // 无 txPr → 回退默认 10pt → px ≈ 13.33
    expect(chart.dataFontPx).toBeCloseTo(13.33, 1);
    expect(chart.legendFontPx).toBeCloseTo(13.33, 1);
    expect(chart.dataColor).toBe("#404040");
    expect(chart.legendColor).toBe("#404040");
    expect(chart.titleColor).toBe("#333333");
    expect(chart.titleFontPx).toBe(16);
    expect(chart.gridColor).toBeNull();
  });

  it("解析字号：图表级 txPr 作图例缺省，dLbls txPr 覆盖数据标签", async () => {
    const xml = `<?xml version="1.0"?>
<c:chartSpace xmlns:c="urn:c" xmlns:a="urn:a">
  <c:chart>
    <c:plotArea>
      <c:pieChart>
        <c:ser>
          <c:cat><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>A</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
        <c:dLbls><c:txPr><a:p><a:pPr><a:defRPr sz="1200"/></a:pPr></a:p></c:txPr></c:dLbls>
      </c:pieChart>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
  </c:chart>
  <c:txPr><a:p><a:pPr><a:defRPr sz="1800"/></a:pPr></a:p></c:txPr>
</c:chartSpace>`;
    const [chart] = await run(xml);
    expect(chart.dataFontPx).toBeCloseTo(16, 1); // 12pt
    expect(chart.legendFontPx).toBeCloseTo(24, 1); // 继承图表级 18pt
  });

  it("解析颜色/标题样式/网格线：优先 txPr 与 axis majorGridlines", async () => {
    const xml = `<?xml version="1.0"?>
<c:chartSpace xmlns:c="urn:c" xmlns:a="urn:a">
  <c:chart>
    <c:title>
      <c:tx><c:rich><a:p><a:r><a:t>T</a:t></a:r></a:p></c:rich></c:tx>
      <c:txPr><a:p><a:pPr><a:defRPr sz="2000"><a:solidFill><a:srgbClr val="AA5500"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>
    </c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/>
        <c:ser>
          <c:cat><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>A</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
        <c:dLbls><c:txPr><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr></c:dLbls>
      </c:barChart>
      <c:valAx>
        <c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="99AABB"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>
      </c:valAx>
    </c:plotArea>
    <c:legend>
      <c:legendPos val="r"/>
      <c:txPr><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="445566"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>
    </c:legend>
  </c:chart>
  <c:txPr><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="778899"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>
</c:chartSpace>`;
    const [chart] = await run(xml);
    expect(chart.dataColor).toBe("#112233");
    expect(chart.legendColor).toBe("#445566");
    expect(chart.titleColor).toBe("#aa5500");
    expect(chart.titleFontPx).toBeCloseTo(26.67, 1); // 20pt
    expect(chart.gridColor).toBe("#99aabb");
  });

  it("解析柱状图：barDir + 多系列簇状 + 系列颜色 + 调色板取主题 accent", async () => {
    const [chart] = await run(barChartXml());
    expect(chart.kind).toBe("bar");
    expect(chart.barDir).toBe("bar");
    expect(chart.series).toHaveLength(2);
    expect(chart.series[0].colorHex).toBe("#123456");
    expect(chart.series[1].colorHex).toBeNull();
    expect(chart.series[1].points.map((p) => p.value)).toEqual([3, 7]);
    expect(chart.palette[0]).toBe("#1111aa");
    expect(chart.gridColor).toBeNull();
  });

  it("缺 chart part 时跳过，不抛错", async () => {
    const charts = await run("", "../charts/missing.xml");
    expect(charts).toEqual([]);
  });
});
