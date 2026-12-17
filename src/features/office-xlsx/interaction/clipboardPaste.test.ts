// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseHtmlTable, parseTsv, planPaste, readClipboardMatrix } from "./clipboardPaste";

describe("parseTsv", () => {
  it("制表符分列、各种换行分行，末尾换行不算新行", () => {
    expect(parseTsv("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(parseTsv("a\n\nb\r")).toEqual([["a"], [""], ["b"]]);
    expect(parseTsv("a\t")).toEqual([["a", ""]]);
  });

  it('引号字段："" 是一个引号，里面可有制表符和换行；字段中间的引号是普通字符', () => {
    expect(parseTsv('"x\ny\t""z"""\tw\nq"r')).toEqual([['x\ny\t"z"', "w"], ['q"r']]);
  });
});

describe("parseHtmlTable", () => {
  it("合并格只放左上角，<br> 是格内换行，文本格式补单引号", () => {
    const html =
      "<html><body><!--StartFragment--><table>" +
      '<tr><td colspan="2" rowspan="2">合并</td><td style=\'mso-number-format:"\\@"\'>001</td></tr>' +
      "<tr><td>行1<br>行2</td></tr>" +
      "<tr><td>  a\n   b </td><td></td><td>3</td></tr>" +
      "</table><!--EndFragment--></body></html>";
    expect(parseHtmlTable(html)).toEqual([
      ["合并", "", "'001"],
      ["", "", "行1\n行2"],
      ["a b", "", "3"],
    ]);
  });

  it("Excel 写在 <style> 类里的文本格式也认", () => {
    const html =
      '<style>.xl65\n\t{mso-number-format:"\\@";}</style><table><tr><td class="xl65">007</td><td>8</td></tr></table>';
    expect(parseHtmlTable(html)).toEqual([["'007", "8"]]);
  });

  it("没有表格返回 null，退回纯文本", () => {
    expect(parseHtmlTable("<p>hi</p>")).toBeNull();
    expect(readClipboardMatrix({ html: "<p>hi</p>", text: "1\t2\n3" })).toEqual([
      ["1", "2"],
      ["3", ""],
    ]);
    expect(readClipboardMatrix({ html: null, text: "" })).toBeNull();
  });
});

describe("planPaste", () => {
  const sel = (r0: number, c0: number, r1: number, c1: number) => ({ r0, c0, r1, c1 });

  it("1×1 填满选区；整数倍平铺；否则从左上角贴", () => {
    expect(planPaste(sel(0, 0, 9, 9), [["x"]])).toEqual({
      ok: true,
      range: sel(0, 0, 9, 9),
      values: [["x"]],
    });
    expect(planPaste(sel(0, 0, 1, 3), [["a", "b"]])).toEqual({
      ok: true,
      range: sel(0, 0, 1, 3),
      values: [
        ["a", "b", "a", "b"],
        ["a", "b", "a", "b"],
      ],
    });
    expect(planPaste(sel(2, 2, 2, 2), [["a", "b"]])).toEqual({
      ok: true,
      range: sel(2, 2, 2, 3),
      values: [["a", "b"]],
    });
  });

  it("超出表格边界或超过 200 万格就不贴", () => {
    expect(planPaste(sel(1_048_575, 0, 1_048_575, 0), [["a"], ["b"]])).toEqual({
      ok: false,
      reason: "outOfBounds",
    });
    expect(planPaste(sel(0, 0, 1_999_999, 1), [["a", "b"]])).toEqual({
      ok: false,
      reason: "tooLarge",
    });
  });
});
