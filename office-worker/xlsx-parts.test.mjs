import { describe, expect, it } from "vitest";

import { partBytes, partsAsZip, readerParts, toPartData } from "./xlsx-parts.mjs";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);

function fakeReader(files) {
  const entries = new Map(Object.keys(files).map((name) => [name, {}]));
  return { entries, read: (name) => Buffer.from(files[name]) };
}

describe("XlsxParts 二进制部件", () => {
  it("toPartData：Buffer 原样、Uint8Array 共享字节、其余按文本", () => {
    expect(toPartData(PNG)).toBe(PNG);
    const view = new Uint8Array(PNG.buffer, PNG.byteOffset + 2, 3);
    expect([...toPartData(view)]).toEqual([0x4e, 0x47, 0x0d]);
    expect(toPartData(12)).toBe("12");
    expect(partBytes("<a/>")).toEqual(Buffer.from("<a/>"));
  });

  it("readerParts 写 Buffer 后 readBytes / changes 拿到原始字节，不经 UTF-8 走样", () => {
    const parts = readerParts(fakeReader({ "xl/workbook.xml": "<workbook/>" }));
    parts.write("xl/media/image1.png", PNG);
    parts.write("xl/drawings/drawing1.xml", "<xdr:wsDr/>");
    expect(parts.readBytes("xl/media/image1.png")).toEqual(PNG);
    expect(parts.readBytes("xl/workbook.xml")).toEqual(Buffer.from("<workbook/>"));
    expect(parts.read("xl/drawings/drawing1.xml")).toBe("<xdr:wsDr/>");
    expect(parts.names()).toContain("xl/media/image1.png");
    const { replace } = parts.changes();
    expect(replace.get("xl/media/image1.png")).toEqual(PNG);
    expect(replace.get("xl/drawings/drawing1.xml")).toEqual(Buffer.from("<xdr:wsDr/>"));
  });

  it("删掉的部件 readBytes 为 null；partsAsZip.file 也能写二进制", () => {
    const parts = readerParts(fakeReader({ "xl/media/old.png": "x" }));
    parts.remove("xl/media/old.png");
    expect(parts.readBytes("xl/media/old.png")).toBeNull();
    partsAsZip(parts).file("xl/media/image2.png", PNG);
    expect(parts.readBytes("xl/media/image2.png")).toEqual(PNG);
  });
});
