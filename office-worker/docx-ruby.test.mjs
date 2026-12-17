import { describe, expect, it } from "vitest";

import { inspectDocx } from "./docx.mjs";
import { hasRuby, rubyRunProps, runMatchesOf } from "./docx-ruby.mjs";
import { nodes } from "./docx-xml.mjs";
import { buildDocx } from "./test-fixtures.mjs";

/** 注音 run：外层 rPr（outer）、注音字 rPr（rt）、被注字 rPr（base）。 */
function rubyRun(base, ruby, { outer = "", rt = "", baseProps = "", pr = "" } = {}) {
  const rubyPr =
    pr ||
    `<w:rubyPr><w:rubyAlign w:val="distributeSpace"/><w:hps w:val="10"/><w:hpsRaise w:val="46"/><w:hpsBaseText w:val="48"/><w:lid w:val="ja-JP"/></w:rubyPr>`;
  return (
    `<w:r>${outer}<w:ruby>${rubyPr}` +
    `<w:rt><w:r>${rt}<w:t>${ruby}</w:t></w:r></w:rt>` +
    `<w:rubyBase><w:r>${baseProps}<w:t>${base}</w:t></w:r></w:rubyBase></w:ruby></w:r>`
  );
}
const run = (text, rPr = "") => `<w:r>${rPr}<w:t>${text}</w:t></w:r>`;
const sz = (halfPt) => `<w:rPr><w:sz w:val="${halfPt}"/><w:szCs w:val="${halfPt}"/></w:rPr>`;

async function inspect(body) {
  return inspectDocx({ docx_base64: await buildDocx(body) });
}

describe("注音 run 扫描（runMatchesOf）", () => {
  it("没有注音时与 nodes(xml, 'r') 逐项相同", () => {
    const xml = `<w:p>${run("甲")}<w:r/>${run("乙", sz(24))}</w:p>`;
    const plain = nodes(xml, "r").map((m) => [m[0], m.index]);
    expect(hasRuby(xml)).toBe(false);
    expect(runMatchesOf(xml).map((m) => [m[0], m.index])).toEqual(plain);
  });

  it("有注音时外层 run 整个算一个，不被 rubyBase 里那层 run 截断", () => {
    const ruby = rubyRun("鬼門", "きもん");
    const xml = `<w:p>${run("前")}${ruby}${run("後")}</w:p>`;
    const runs = runMatchesOf(xml);
    expect(runs.map((m) => m[0])).toEqual([run("前"), ruby, run("後")]);
    expect(runs[1].index).toBe(xml.indexOf(ruby));
  });

  it("rubyRunProps 分出外层与被注字两层 rPr；普通 run 返回 null", () => {
    const props = rubyRunProps(rubyRun("中", "zhōng", { outer: sz(28), baseProps: sz(24) }));
    expect(props).toEqual({ outer: sz(28), base: sz(24) });
    expect(rubyRunProps(run("中"))).toBeNull();
  });
});

describe("注音解析（inspect）", () => {
  it("正文只算被注字，注音字进 run.ruby（字号取 hps，抬高与排法照写）", async () => {
    const body = `<w:p>${rubyRun("鬼門", "きもん", { baseProps: sz(48) })}${run("の", sz(48))}</w:p>`;
    const doc = await inspect(body);
    const paragraph = doc.blocks[0];
    expect(paragraph.text).toBe("鬼門の");
    const [first, second] = paragraph.runs;
    expect(first.text).toBe("鬼門");
    expect(first.style.sizeHalfPt).toBe(48);
    expect(first.ruby).toMatchObject({ text: "きもん", raiseHalfPt: 46, align: "distributeSpace" });
    expect(first.ruby.style.sizeHalfPt).toBe(10);
    expect(second.ruby ?? null).toBeNull();
  });

  it("w:rt 里写了字号时以它为准；没写 hpsRaise / rubyAlign 时不输出", async () => {
    const pr = `<w:rubyPr><w:hps w:val="10"/></w:rubyPr>`;
    const body = `<w:p>${rubyRun("中", "zhōng", { pr, rt: sz(12), baseProps: sz(24) })}</w:p>`;
    const ruby = (await inspect(body)).blocks[0].runs[0].ruby;
    expect(ruby.text).toBe("zhōng");
    expect(ruby.style.sizeHalfPt).toBe(12);
    expect(ruby).not.toHaveProperty("raiseHalfPt");
    expect(ruby).not.toHaveProperty("align");
  });

  it("被注字继承外层 run 的格式，自己的 rPr 叠在上面", async () => {
    const body = `<w:p>${rubyRun("東京", "とうきょう", { outer: `<w:rPr><w:b/><w:sz w:val="22"/></w:rPr>`, baseProps: sz(26) })}</w:p>`;
    const first = (await inspect(body)).blocks[0].runs[0];
    expect(first.style.bold).toBe(true);
    expect(first.style.sizeHalfPt).toBe(26);
  });

  it("单元格里的注音同样只算被注字", async () => {
    const cell = `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p>${rubyRun("国", "guó", { baseProps: sz(24) })}</w:p></w:tc>`;
    const body = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl><w:p/>`;
    const doc = await inspect(body);
    const table = doc.blocks.find((block) => block.kind === "table");
    const paragraph = table.rows[0].cells[0].paragraphs[0];
    expect(paragraph.text).toBe("国");
    expect(paragraph.runs[0].ruby.text).toBe("guó");
  });
});
