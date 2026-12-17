import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DocxRun, DocxRunStyle } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { DocxRunSpan } from "../../ui/DocxRunSpan";
import {
  cssFontFamily,
  fontSlotOf,
  paragraphSpaceEdges,
  registerDocxFontFallbacks,
  splitFontSegments,
} from "../../ui/docxFontStack";

function runOf(style: Partial<DocxRunStyle>, text = "字A"): DocxRun {
  return {
    id: "r-1",
    text,
    style: {
      bold: false,
      italic: false,
      underline: false,
      fontFamily: "宋体",
      latinFontFamily: "Times New Roman",
      color: "",
      sizeHalfPt: 21,
      ...style,
    } as DocxRunStyle,
  };
}

describe("字符 → 字体槽位", () => {
  it("无 hint：CJK 归东亚，ASCII 归 ascii，其余拉丁归 hAnsi，阿拉伯 / 希伯来归 cs", () => {
    expect(fontSlotOf("字", null)).toBe("eastAsia");
    expect(fontSlotOf("，", null)).toBe("eastAsia");
    expect(fontSlotOf("A", null)).toBe("ascii");
    expect(fontSlotOf("é", null)).toBe("hAnsi");
    expect(fontSlotOf("“", null)).toBe("hAnsi");
    expect(fontSlotOf("§", null)).toBe("hAnsi");
    expect(fontSlotOf("ب", null)).toBe("cs");
    expect(fontSlotOf("א", null)).toBe("cs");
  });

  it("hint=eastAsia：§ ° × № Ё “ ” ‘ · 改归东亚（WPS 实测），é 与 ASCII 不变", () => {
    for (const ch of ["§", "°", "×", "№", "Ё", "“", "”", "‘", "·"]) {
      expect(fontSlotOf(ch, "eastAsia")).toBe("eastAsia");
    }
    expect(fontSlotOf("é", "eastAsia")).toBe("hAnsi");
    expect(fontSlotOf("A", "eastAsia")).toBe("ascii");
  });

  it("hint=eastAsia：数学运算符、数字形式、€、下标、希腊字母、声调符号、拼音带调字母改归东亚（y32）", () => {
    const moved = "≥≤≠≈∞∑√∩Ⅰⅰⅱ⅓€₁αβπμΔΩˇˉˊˋ˙āēěīńňōūɑɡƒ";
    for (const ch of moved) {
      expect(fontSlotOf(ch, "eastAsia")).toBe("eastAsia");
      expect(fontSlotOf(ch, null)).toBe("hAnsi");
    }
  });

  it("hint=eastAsia：其余带调拉丁字母与 £ © µ 不变（y32）", () => {
    for (const ch of "àáèêìíòóùúüñçœłčǎǐǒǔǖǘǚǜ£©µ") {
      expect(fontSlotOf(ch, "eastAsia")).toBe("hAnsi");
    }
  });
});

describe("按槽位切分 run 文本", () => {
  it("缺 hAnsi / cs 槽位时回落西文字体；挨着汉字的空格用东亚字体，西文字之间的用西文字体", () => {
    const run = runOf({}, "中文 ABC é§");
    expect(splitFontSegments(run, run.text)).toEqual([
      { text: "中文 ", font: "宋体" },
      { text: "ABC é§", font: "Times New Roman" },
    ]);
  });

  it("各槽位独立取字体；hint=eastAsia 时引号用东亚字体", () => {
    const run = runOf(
      { hAnsiFontFamily: "Arial", csFontFamily: "Arial Unicode MS", fontHint: "eastAsia" },
      "A“é”ب",
    );
    expect(splitFontSegments(run, run.text)).toEqual([
      { text: "A", font: "Times New Roman" },
      { text: "“", font: "宋体" },
      { text: "é", font: "Arial" },
      { text: "”", font: "宋体" },
      { text: "ب", font: "Arial Unicode MS" },
    ]);
  });

  it("hint 引号与前后同字体的 CJK 合为一段（不压缩、不加额外样式，按东亚字体自然步进）", () => {
    const run = runOf({ fontHint: "eastAsia" }, "字“”· 字");
    expect(splitFontSegments(run, run.text)).toEqual([{ text: "字“”· 字", font: "宋体" }]);
  });

  it("没有西文字体时全部用主字体", () => {
    const run = runOf({ latinFontFamily: null }, "字A“");
    expect(splitFontSegments(run, run.text)).toEqual([{ text: "字A“", font: "宋体" }]);
  });

  it("不间断空格 U+00A0 用西文字体，不跟随前面的汉字（h4_tail_space_c15）", () => {
    const run = runOf({}, "字\u00a0\u00a0字");
    expect(splitFontSegments(run, run.text)).toEqual([
      { text: "字", font: "宋体" },
      { text: "\u00a0\u00a0", font: "Times New Roman" },
      { text: "字", font: "宋体" },
    ]);
  });

  // y29（WPS 实测）：只有前后紧邻都是西文槽位非空白字的单个空格用西文字体，其余都用东亚字体。
  it("半角空格：西文词间单个空格用西文字体，连续空格、挨着汉字的空格用东亚字体", () => {
    const run = runOf({}, "ab cd  ef 字 字");
    expect(splitFontSegments(run, run.text)).toEqual([
      { text: "ab cd", font: "Times New Roman" },
      { text: "  ", font: "宋体" },
      { text: "ef", font: "Times New Roman" },
      { text: " 字 字", font: "宋体" },
    ]);
  });

  it("半角空格：文字首尾的空格看相邻 run 的字，不给邻字按段首 / 段末算东亚", () => {
    const run = runOf({}, " ");
    expect(splitFontSegments(run, run.text)).toEqual([{ text: " ", font: "宋体" }]);
    expect(splitFontSegments(run, run.text, { before: true, after: true })).toEqual([
      { text: " ", font: "Times New Roman" },
    ]);
    expect(splitFontSegments(run, run.text, { before: true, after: false })).toEqual([
      { text: " ", font: "宋体" },
    ]);
    const tail = runOf({}, "ab ");
    expect(splitFontSegments(tail, tail.text, { before: false, after: true })).toEqual([
      { text: "ab ", font: "Times New Roman" },
    ]);
  });

  it("paragraphSpaceEdges：邻字跨 run 计算；没有任何一段以空格开头或结尾时返回 null", () => {
    const runs = ["ab", " ", "cd", " ", "字"].map((text, i) => ({
      ...runOf({}, text),
      id: `r-${i}`,
    }));
    const edges = paragraphSpaceEdges(runs, DOCX_REVIEW_VIEW.MARKUP);
    expect(edges?.get("r-1")?.text).toEqual({ before: true, after: true });
    expect(edges?.get("r-3")?.text).toEqual({ before: true, after: false });
    expect(edges?.get("r-0")?.text).toEqual({ before: false, after: false });
    const plain = ["ab cd", "字"].map((text, i) => ({ ...runOf({}, text), id: `r-${i}` }));
    expect(paragraphSpaceEdges(plain, DOCX_REVIEW_VIEW.MARKUP)).toBeNull();
  });
});

describe("CSS 字体栈", () => {
  it("请求名在前、回退依次在后，大小写不敏感；未注册的只给请求名", () => {
    registerDocxFontFallbacks({ 仿宋_GB2312: ["FangSong", "SimSun"] });
    expect(cssFontFamily("仿宋_gb2312")).toBe('"仿宋_gb2312", "FangSong", "SimSun"');
    expect(cssFontFamily("Arial")).toBe("Arial");
    expect(cssFontFamily(null)).toBeUndefined();
  });

  it("DocxRunSpan 外层与西文分段都带回退栈", () => {
    registerDocxFontFallbacks({ "Font Missing": ["Arial"], 宋体X: ["SimSun"] });
    const run = runOf({ fontFamily: "宋体X", latinFontFamily: "Font Missing" }, "字A");
    const view = render(<DocxRunSpan run={run} />);
    const outer = view.container.firstElementChild as HTMLElement;
    expect(outer.style.fontFamily).toContain("SimSun");
    const latin = Array.from(outer.querySelectorAll("span")).find((el) => el.textContent === "A");
    expect(latin?.style.fontFamily).toContain("Arial");
  });

  it("换字体的分段不撑高行盒（line-height: 0），同字体部分不包 span", () => {
    const run = runOf({}, "中文ABC");
    const view = render(<DocxRunSpan run={run} />);
    const outer = view.container.firstElementChild as HTMLElement;
    const spans = Array.from(outer.querySelectorAll("span"));
    const latin = spans.find((el) => el.textContent === "ABC");
    expect(latin?.style.lineHeight).toBe("0");
    const cjk = spans.find((el) => el.textContent === "中文");
    expect(cjk?.style.lineHeight ?? "").toBe("");
  });

  it("缺字体同时用在东亚与西文槽位：西文字段（含两侧是西文的空格）换成西文栈，汉字仍用合并栈", () => {
    registerDocxFontFallbacks({ 某某黑体: ["SimSun", "Arial"] }, { 某某黑体: ["Arial", "SimSun"] });
    const run = runOf({ fontFamily: "某某黑体", latinFontFamily: "某某黑体" }, "汉字ab cd，");
    expect(splitFontSegments(run, run.text)).toEqual([
      { text: "汉字", font: "某某黑体" },
      { text: "ab cd", font: "某某黑体", latin: true },
      { text: "，", font: "某某黑体" },
    ]);
    expect(cssFontFamily("某某黑体")).toBe('"某某黑体", "SimSun", "Arial"');
    expect(cssFontFamily("某某黑体", true)).toBe('"某某黑体", "Arial", "SimSun"');
    // 没有西文栈的字体：latin 参数不起作用。
    expect(cssFontFamily("仿宋_GB2312", true)).toBe('"仿宋_GB2312", "FangSong", "SimSun"');

    const view = render(<DocxRunSpan run={run} />);
    const outer = view.container.firstElementChild as HTMLElement;
    const order = (family: string) => family.indexOf("Arial") < family.indexOf("SimSun");
    expect(order(outer.style.fontFamily)).toBe(false);
    const latin = Array.from(outer.querySelectorAll("span")).find(
      (el) => el.textContent === "ab cd",
    );
    expect(latin).toBeDefined();
    expect(order(latin!.style.fontFamily)).toBe(true);
  });

  it("没有西文栈时切分结果不带 latin（与引入前逐字一致）", () => {
    const run = runOf({ fontFamily: "宋体X", latinFontFamily: "宋体X" }, "字AB");
    expect(splitFontSegments(run, run.text)).toEqual([{ text: "字AB", font: "宋体X" }]);
  });
});
