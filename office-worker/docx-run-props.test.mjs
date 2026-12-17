import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const THEME = `<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="t"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2></a:clrScheme></a:themeElements></a:theme>`;

function run(rPr, text = "字") {
  return `<w:p><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
}

async function runStyles(body, stylesBody = "") {
  const base64 = await buildDocx(body, stylesBody, { "word/theme/theme1.xml": THEME });
  const result = await inspectDocx({ docx_base64: base64 });
  return result.blocks.filter((b) => b.kind === "paragraph").map((b) => b.runs[0].style);
}

describe("run 开关属性与下划线", () => {
  it("w:u val=none / w:b val=none|0|false|off 都是关闭", async () => {
    const styles = await runStyles(
      [
        run('<w:u w:val="none"/>'),
        run('<w:b w:val="none"/>'),
        run('<w:b w:val="0"/>'),
        run('<w:b w:val="false"/>'),
        run('<w:i w:val="off"/>'),
        run("<w:b/><w:i/>"),
      ].join(""),
    );
    expect(styles[0].underline).toBe(false);
    expect(styles[0].underlineStyle).toBeUndefined();
    expect(styles.slice(1, 4).map((s) => s.bold)).toEqual([false, false, false]);
    expect(styles[4].italic).toBe(false);
    expect(styles[5]).toMatchObject({ bold: true, italic: true });
  });

  it("下划线类型与颜色进模型；缺 val 按 single", async () => {
    const styles = await runStyles(
      [
        run('<w:u w:val="double" w:color="FF0000"/>'),
        run('<w:u w:val="wave"/>'),
        run("<w:u/>"),
        run('<w:u w:val="dotted" w:color="auto" w:themeColor="accent2"/>'),
      ].join(""),
    );
    expect(styles.map((s) => s.underlineStyle)).toEqual(["double", "wave", "single", "dotted"]);
    expect(styles.map((s) => s.underlineColor)).toEqual(["FF0000", null, null, "C0504D"]);
  });

  it("run 上 u=none 关掉样式继承来的下划线；run 自己的 w:u 不继承样式的下划线颜色", async () => {
    const stylesBody =
      '<w:style w:type="character" w:styleId="U"><w:rPr><w:u w:val="double" w:color="00FF00"/></w:rPr></w:style>';
    const styles = await runStyles(
      [run('<w:rStyle w:val="U"/><w:u w:val="none"/>'), run('<w:rStyle w:val="U"/><w:u w:val="dash"/>')].join(""),
      stylesBody,
    );
    expect(styles[0].underline).toBe(false);
    expect("underlineStyle" in styles[0]).toBe(false);
    expect(styles[1]).toMatchObject({ underline: true, underlineStyle: "dash", underlineColor: null });
  });
});

describe("主题色明暗（WPS 实测值）", () => {
  it("themeTint / themeShade 按 HSL 亮度调整，且主题色优先于 w:val", async () => {
    const styles = await runStyles(
      [
        run('<w:color w:val="000000" w:themeColor="accent1"/>'),
        run('<w:color w:val="000000" w:themeColor="accent1" w:themeTint="99"/>'),
        run('<w:color w:val="000000" w:themeColor="accent1" w:themeTint="33"/>'),
        run('<w:color w:val="000000" w:themeColor="accent1" w:themeShade="BF"/>'),
        run('<w:color w:val="000000" w:themeColor="accent2" w:themeTint="99"/>'),
        run('<w:color w:val="123456"/>'),
      ].join(""),
    );
    expect(styles.map((s) => s.color)).toEqual(["4F81BD", "95B3D7", "DCE6F2", "376092", "D99694", "123456"]);
  });

  it("底纹 themeFill 也应用 themeFillTint / themeFillShade", async () => {
    const body =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:themeFill="accent1" w:themeFillTint="66"/></w:tcPr><w:p><w:r><w:t>格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const base64 = await buildDocx(body, "", { "word/theme/theme1.xml": THEME });
    const result = await inspectDocx({ docx_base64: base64 });
    const table = result.blocks.find((b) => b.kind === "table");
    expect(table.rows[0].cells[0].style.shadingColor).toBe("B9CDE5");
  });
});
