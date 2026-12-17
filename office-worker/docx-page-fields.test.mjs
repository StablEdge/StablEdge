import { describe, expect, it } from "vitest";
import { nodes } from "./docx-xml.mjs";
import { pageFieldOf, pageFieldRuns } from "./docx-page-fields.mjs";

const run = (inner) => `<w:r>${inner}</w:r>`;
const fldChar = (type) => `<w:fldChar w:fldCharType="${type}"/>`;
const instr = (code) => `<w:instrText xml:space="preserve">${code}</w:instrText>`;
const text = (value) => `<w:t>${value}</w:t>`;
/** 复杂域：begin / 代码 / separate / 各结果 run / end，各占一个 run。 */
const complex = (code, results = ["1"]) =>
  run(fldChar("begin")) + run(instr(code)) + run(fldChar("separate")) + results.map((r) => run(text(r))).join("") + run(fldChar("end"));
const fieldsOf = (pXml) => pageFieldRuns(pXml, nodes(pXml, "r"));

describe("页码域代码（WPS 实测 hf_fmt / hf_misc）", () => {
  it("页码域认 PAGE / NUMPAGES / SECTIONPAGES，不区分大小写；不重算的域返回 null", () => {
    expect(pageFieldOf(" PAGE ")).toEqual({ kind: "page" });
    expect(pageFieldOf("numpages")).toEqual({ kind: "numPages" });
    expect(pageFieldOf(" SectionPages ")).toEqual({ kind: "sectionPages" });
    expect(pageFieldOf(" PAGEREF _Toc1 \\h ")).toBeNull();
    expect(pageFieldOf(" AUTHOR ")).toBeNull();
    expect(pageFieldOf("")).toBeNull();
  });

  it("DATE / TIME 带 \\@ 图样时标（引号里 \\x 转义成 x）；没有图样或锁定的不标", () => {
    expect(pageFieldOf(' DATE \\@ "yyyy年M月d日" ')).toEqual({ kind: "date", picture: "yyyy年M月d日" });
    expect(pageFieldOf(" TIME \\@&quot;HH:mm&quot; ")).toEqual({ kind: "time", picture: "HH:mm" });
    expect(pageFieldOf(`DATE \\@"d'. 'MMM\\ yy"`)).toEqual({ kind: "date", picture: "d'. 'MMM yy" });
    expect(pageFieldOf(" DATE ")).toBeNull();
    expect(pageFieldOf(' DATE \\@ "yy" ', { locked: true })).toBeNull();
    expect(pageFieldOf(" PAGE ", { locked: true })).toEqual({ kind: "page" });
  });

  it("STYLEREF：参数是样式名原文，\\l 从页底找，带编号类开关的不标", () => {
    expect(pageFieldOf(' STYLEREF "标题 1" \\* MERGEFORMAT ')).toEqual({ kind: "styleRef", argument: "标题 1" });
    expect(pageFieldOf(" STYLEREF Untertitel ")).toEqual({ kind: "styleRef", argument: "Untertitel" });
    expect(pageFieldOf(" STYLEREF 1 \\l ")).toEqual({ kind: "styleRef", argument: "1", fromBottom: true });
    expect(pageFieldOf(" STYLEREF 1 \\n ")).toBeNull();
    expect(pageFieldOf(" STYLEREF ")).toBeNull();
  });

  it("格式开关换成 pgNumType 的格式名；MERGEFORMAT 不算格式", () => {
    expect(pageFieldOf("PAGE \\* MERGEFORMAT")).toEqual({ kind: "page" });
    expect(pageFieldOf("PAGE \\* Arabic \\* MERGEFORMAT")).toEqual({ kind: "page", format: "decimal" });
    expect(pageFieldOf("PAGE  \\* ArabicDash")).toEqual({ kind: "page", format: "numberInDash" });
    expect(pageFieldOf("NUMPAGES \\* CHINESENUM2")).toEqual({ kind: "numPages", format: "chineseLegalSimplified" });
    expect(pageFieldOf("PAGE \\*Ordinal")).toEqual({ kind: "page", format: "ordinal" });
    expect(pageFieldOf("PAGE \\* DBCHAR")).toEqual({ kind: "page", format: "decimalFullWidth" });
  });

  it("不是数字格式的开关按十进制（不跟节的页码格式）；几个开关时第一个说了算（WPS 实测 hf_sw）", () => {
    for (const name of ["Upper", "Lower", "FirstCap", "Caps", "CHARFORMAT", "Foo", "constructor"]) {
      expect(pageFieldOf(`PAGE \\* ${name}`)).toEqual({ kind: "page", format: "decimal" });
    }
    expect(pageFieldOf("PAGE \\* Upper \\* MERGEFORMAT")).toEqual({ kind: "page", format: "decimal" });
    expect(pageFieldOf("PAGE \\* MERGEFORMAT \\* Upper")).toEqual({ kind: "page", format: "decimal" });
    expect(pageFieldOf("PAGE \\* roman \\* Upper")).toEqual({ kind: "page", format: "lowerRoman" });
    expect(pageFieldOf("PAGE \\* Upper \\* roman")).toEqual({ kind: "page", format: "decimal" });
    expect(pageFieldOf("PAGE \\* roman \\* Arabic")).toEqual({ kind: "page", format: "lowerRoman" });
  });

  it("罗马数字 / 字母按开关首字母的大小写分大小写", () => {
    expect(pageFieldOf("PAGE \\* ROMAN").format).toBe("upperRoman");
    expect(pageFieldOf("PAGE \\* Roman").format).toBe("upperRoman");
    expect(pageFieldOf("PAGE \\* roman").format).toBe("lowerRoman");
    expect(pageFieldOf("PAGE \\* ALPHABETIC").format).toBe("upperLetter");
    expect(pageFieldOf("PAGE \\* alphabetic").format).toBe("lowerLetter");
  });

  it("域代码里的 XML 实体先还原", () => {
    expect(pageFieldOf("PAGE \\* &quot;x&quot; \\* roman")).toEqual({ kind: "page", format: "lowerRoman" });
  });
});

describe("页码域落在哪些 run 上", () => {
  it("没有域的段落返回 null", () => {
    expect(fieldsOf(`<w:p>${run(text("页脚"))}</w:p>`)).toBeNull();
  });

  it("复杂域：结果 run 带 field，前后的普通 run 不带", () => {
    const pXml = `<w:p>${run(text("第 "))}${complex(" PAGE ")}${run(text(" 页"))}</w:p>`;
    expect(fieldsOf(pXml)).toEqual([undefined, undefined, undefined, undefined, { kind: "page" }, undefined, undefined]);
  });

  it("结果占多个 run：第一个带 field，其余标 continued", () => {
    const fields = fieldsOf(`<w:p>${complex("PAGE \\* ROMAN", ["X", "IV"])}</w:p>`);
    expect(fields[3]).toEqual({ kind: "page", format: "upperRoman" });
    expect(fields[4]).toEqual({ kind: "page", format: "upperRoman", continued: true });
    expect(fields[5]).toBeUndefined();
  });

  it("没有结果 run 的域标在 end 所在的 run 上", () => {
    const pXml = `<w:p>${run(fldChar("begin"))}${run(instr("PAGE"))}${run(fldChar("end"))}</w:p>`;
    expect(fieldsOf(pXml)).toEqual([undefined, undefined, { kind: "page" }]);
  });

  it("代码分成几段 w:instrText 时拼起来认", () => {
    const pXml = `<w:p>${run(fldChar("begin"))}${run(instr(" NUM"))}${run(instr("PAGES "))}${run(fldChar("separate"))}${run(text("9"))}${run(fldChar("end"))}</w:p>`;
    expect(fieldsOf(pXml)[4]).toEqual({ kind: "numPages" });
  });

  it("begin、代码、separate、结果、end 写在同一个 run 里也认", () => {
    const pXml = `<w:p>${run(fldChar("begin") + instr("PAGE") + fldChar("separate") + text("3") + fldChar("end"))}</w:p>`;
    expect(fieldsOf(pXml)).toEqual([{ kind: "page" }]);
  });

  it("简单域（w:fldSimple）里的 run 同样标记", () => {
    const pXml = `<w:p><w:fldSimple w:instr=" SECTIONPAGES  \\* MERGEFORMAT ">${run(text("2"))}${run(text("0"))}</w:fldSimple>${run(text("页"))}</w:p>`;
    expect(fieldsOf(pXml)).toEqual([{ kind: "sectionPages" }, { kind: "sectionPages", continued: true }, undefined]);
  });

  it("一段里几个域各标各的；不重算的域（如作者）不标", () => {
    const pXml = `<w:p>${complex("PAGE")}${run(text("/"))}${complex("NUMPAGES")}${complex('DATE \\@ "yyyy"', ["2026"])}${complex("AUTHOR", ["a"])}</w:p>`;
    const fields = fieldsOf(pXml);
    expect(fields.filter(Boolean)).toEqual([{ kind: "page" }, { kind: "numPages" }, { kind: "date", picture: "yyyy" }]);
    expect(fields[3]).toEqual({ kind: "page" });
    expect(fields[9]).toEqual({ kind: "numPages" });
    expect(fields[14]).toEqual({ kind: "date", picture: "yyyy" });
  });

  it("锁定的域（w:fldLock）里日期不标、页码照旧标", () => {
    const locked = (code) => run(`<w:fldChar w:fldCharType="begin" w:fldLock="1"/>`) + run(instr(code)) + run(fldChar("separate")) + run(text("1")) + run(fldChar("end"));
    expect(fieldsOf(`<w:p>${locked('DATE \\@ "yy"')}</w:p>`)).toBeNull();
    expect(fieldsOf(`<w:p>${locked("PAGE")}</w:p>`)[3]).toEqual({ kind: "page" });
  });

  it("套在别的域的代码里的页码域不是显示内容，不标；外层域的结果照旧", () => {
    const inner = complex("PAGE", ["5"]);
    const pXml =
      `<w:p>${run(fldChar("begin"))}${run(instr(" IF "))}${inner}${run(instr(' = 1 "首" "非首" '))}` +
      `${run(fldChar("separate"))}${run(text("非首"))}${run(fldChar("end"))}</w:p>`;
    expect(fieldsOf(pXml)).toBeNull();
  });
});
