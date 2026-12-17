import { describe, expect, it } from "vitest";
import { parseFontFace, readFontDisplayName, readFontFamilyLabel } from "./fontFileLabel";

function u16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function bytesOf(text: string): number[] {
  const encoded = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    encoded[index * 2] = (code >> 8) & 0xff;
    encoded[index * 2 + 1] = code & 0xff;
  }
  return [...encoded];
}

/** 造一份只含 name 表的 sfnt，Windows 平台、name ID 16。 */
function sfntWithFamily(family: string): Uint8Array {
  const familyBytes = bytesOf(family);
  const stringOffset = 6 + 12;
  const nameTable = [
    ...u16(0),
    ...u16(1),
    ...u16(stringOffset),
    ...u16(3),
    ...u16(1),
    ...u16(0x0409),
    ...u16(16),
    ...u16(familyBytes.length),
    ...u16(0),
    ...familyBytes,
  ];
  const tableOffset = 12 + 16;
  return new Uint8Array([
    0x00,
    0x01,
    0x00,
    0x00,
    ...u16(1),
    0,
    0,
    0,
    0,
    0,
    0,
    ..."name".split("").map((char) => char.charCodeAt(0)),
    0,
    0,
    0,
    0,
    ...u32(tableOffset),
    ...u32(nameTable.length),
    ...nameTable,
  ]);
}

describe("字体文件显示名", () => {
  it("读 name 表里的字体族名", () => {
    expect(readFontDisplayName(sfntWithFamily("霞鹜文楷"), "ignored.ttf")).toBe("霞鹜文楷");
  });

  it("集合字体读第一套字体的族名", () => {
    const font = sfntWithFamily("LXGW WenKai");
    // TTC 里表偏移从整个文件开头算，嵌进去的单字体偏移要加上文件头。
    const header = 16;
    font.set(u32(header + 28), 20);
    const file = new Uint8Array([
      ..."ttcf".split("").map((char) => char.charCodeAt(0)),
      ...u32(0x00010000),
      ...u32(1),
      ...u32(header),
      ...font,
    ]);
    expect(readFontDisplayName(file, "bundle.ttc")).toBe("LXGW WenKai");
  });

  it("读不出名字时用文件名", () => {
    expect(readFontDisplayName(new Uint8Array([1, 2, 3]), "C:\\Fonts\\霞鹜文楷.woff2")).toBe(
      "霞鹜文楷",
    );
  });

  it("同一家族的多个字重只得到一个名字", () => {
    const regular = sfntWithFamily("霞鹜文楷");
    const bold = sfntWithFamily("霞鹜文楷");
    expect(
      readFontFamilyLabel([
        { bytes: regular, sourceName: "Regular.ttf" },
        { bytes: bold, sourceName: "Bold.ttf" },
      ]),
    ).toBe("霞鹜文楷");
  });

  it("可变字体用字重轴的范围", () => {
    const family = sfntWithFamily("Variable Kai");
    const axis = [
      ..."wght".split("").map((char) => char.charCodeAt(0)),
      ...u32(200 * 65536),
      ...u32(400 * 65536),
      ...u32(900 * 65536),
      0,
      0,
      0,
      0,
    ];
    const fvar = [
      ...u16(1),
      ...u16(0),
      ...u16(16),
      ...u16(2),
      ...u16(1),
      ...u16(20),
      ...u16(0),
      ...u16(0),
      ...axis,
    ];
    const tableOffset = 12 + 32;
    const file = new Uint8Array([
      0x00,
      0x01,
      0x00,
      0x00,
      ...u16(2),
      0,
      0,
      0,
      0,
      0,
      0,
      ..."name".split("").map((char) => char.charCodeAt(0)),
      0,
      0,
      0,
      0,
      ...u32(tableOffset),
      ...u32(family.length - (12 + 16)),
      ..."fvar".split("").map((char) => char.charCodeAt(0)),
      0,
      0,
      0,
      0,
      ...u32(tableOffset + (family.length - (12 + 16))),
      ...u32(fvar.length),
      ...family.slice(12 + 16),
      ...fvar,
    ]);
    expect(parseFontFace(file).weight).toBe("200 900");
    expect(parseFontFace(file).family).toBe("Variable Kai");
  });
});
