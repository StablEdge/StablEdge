import { describe, expect, it } from "vitest";
import { NUL_CHAR, stripNul } from "./nulChar";

describe("stripNul", () => {
  it("去掉开头、中间、结尾的 NUL", () => {
    expect(stripNul(`${NUL_CHAR}abc`)).toBe("abc");
    expect(stripNul(`a${NUL_CHAR}b${NUL_CHAR}${NUL_CHAR}c`)).toBe("abc");
    expect(stripNul(`abc${NUL_CHAR}`)).toBe("abc");
  });

  it("纯 NUL 变成空串", () => {
    expect(stripNul(NUL_CHAR.repeat(3))).toBe("");
  });

  it("不含 NUL 时原样返回，其它控制字符保留", () => {
    const text = "tab\there\nline\u0001";
    expect(stripNul(text)).toBe(text);
    expect(stripNul("")).toBe("");
  });
});
