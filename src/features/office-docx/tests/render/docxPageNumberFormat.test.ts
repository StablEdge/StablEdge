import { describe, expect, it } from "vitest";

import { formatPageNumber } from "../../ui/docxPageNumberFormat";

function each(format: string | null, values: number[]): string[] {
  return values.map((value) => formatPageNumber(value, format));
}

describe("页码的显示格式（WPS 实测 hf_fmt）", () => {
  it("没写格式、decimal、不认识的格式都是十进制", () => {
    expect(each(null, [0, 1, 347])).toEqual(["0", "1", "347"]);
    expect(each("decimal", [10, 1001])).toEqual(["10", "1001"]);
    expect(each("cardinalText", [12])).toEqual(["12"]);
  });

  it("罗马数字：1–1000；0 是空串；1001 起退回十进制", () => {
    expect(each("upperRoman", [1, 4, 9, 14, 40, 90, 347, 400, 999, 1000])).toEqual([
      "I",
      "IV",
      "IX",
      "XIV",
      "XL",
      "XC",
      "CCCXLVII",
      "CD",
      "CMXCIX",
      "M",
    ]);
    expect(each("lowerRoman", [19, 347])).toEqual(["xix", "cccxlvii"]);
    expect(each("upperRoman", [0, 1001, 2024])).toEqual(["", "1001", "2024"]);
  });

  it("字母：双射 26 进制（27 = AA、53 = BA、703 = AAA）；0 显示 A", () => {
    expect(each("upperLetter", [0, 1, 26, 27, 52, 53, 702, 703])).toEqual([
      "A",
      "A",
      "Z",
      "AA",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
    expect(each("lowerLetter", [4, 40])).toEqual(["d", "an"]);
  });

  it("中文数字：三种写法同一套；零只写一个，末尾的零不写", () => {
    const values = [0, 1, 10, 11, 20, 100, 110, 702, 1000, 2024];
    const expected = [
      "〇",
      "一",
      "十",
      "十一",
      "二十",
      "一百",
      "一百一十",
      "七百〇二",
      "一千",
      "二千〇二十四",
    ];
    expect(each("chineseCounting", values)).toEqual(expected);
    expect(each("chineseCountingThousand", values)).toEqual(expected);
    expect(each("ideographDigital", values)).toEqual(expected);
  });

  it("中文大写：十位的壹不省", () => {
    expect(each("chineseLegalSimplified", [0, 1, 10, 11, 20, 100, 110, 702, 1000, 2024])).toEqual([
      "零",
      "壹",
      "壹拾",
      "壹拾壹",
      "贰拾",
      "壹佰",
      "壹佰壹拾",
      "柒佰零贰",
      "壹仟",
      "贰仟零贰拾肆",
    ]);
  });

  it("其余格式：两侧连字符、全角、圈号（1–20）、补零、英文序数、十六进制", () => {
    expect(each("numberInDash", [0, 12])).toEqual(["- 0 -", "- 12 -"]);
    expect(each("decimalFullWidth", [7, 120])).toEqual(["７", "１２０"]);
    expect(each("decimalEnclosedCircle", [0, 1, 20, 21])).toEqual(["0", "①", "⑳", "21"]);
    expect(each("decimalZero", [0, 7, 10, 123])).toEqual(["00", "07", "10", "123"]);
    expect(each("ordinal", [1, 2, 3, 4, 11, 12, 13, 21, 101, 111, 1001])).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "101st",
      "111th",
      "1001st",
    ]);
    expect(each("hex", [10, 255, 347])).toEqual(["A", "FF", "15B"]);
  });
});
