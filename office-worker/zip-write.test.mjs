import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import { memoryZipReader } from "./zip-write.test-helper.mjs";
import { crc32, writeZipFromReader } from "./zip-write.mjs";

const dir = mkdtempSync(join(tmpdir(), "zip-write-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;
function outPath() {
  seq += 1;
  return join(dir, `out-${seq}.zip`);
}

const PARTS = {
  "[Content_Types].xml": "<Types/>",
  "xl/workbook.xml": "<workbook>" + "x".repeat(5000) + "</workbook>",
  "xl/worksheets/sheet1.xml": "<worksheet>" + "<row/>".repeat(2000) + "</worksheet>",
  "xl/media/image1.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
};

async function fixture({ streamFiles = false } = {}) {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(PARTS)) {
    const store = name.endsWith(".png");
    zip.file(name, data, {
      createFolders: false,
      compression: store ? "STORE" : "DEFLATE",
      comment: store ? "图片注释" : undefined,
    });
  }
  return zip.generateAsync({ type: "nodebuffer", streamFiles, compression: "DEFLATE" });
}

async function contents(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const out = {};
  for (const name of Object.keys(zip.files)) out[name] = (await zip.file(name).async("nodebuffer")).toString("latin1");
  return { zip, out };
}

function asText(value) {
  return Buffer.isBuffer(value) ? value.toString("latin1") : value;
}

describe("writeZipFromReader", () => {
  it.each([false, true])("没改的部件压缩字节原样拷贝，改过的重压（streamFiles=%s）", async (streamFiles) => {
    const source = await fixture({ streamFiles });
    const reader = memoryZipReader(source);
    const path = outPath();
    const sheet = Buffer.from("<worksheet><row r=\"1\"/></worksheet>");
    const stats = writeZipFromReader(reader, path, { replace: new Map([["xl/worksheets/sheet1.xml", sheet]]) });
    expect(stats).toMatchObject({ copied: 3, rewritten: 1, removed: 0 });

    const written = readFileSync(path);
    const after = memoryZipReader(written);
    expect([...after.entries.keys()]).toEqual([...reader.entries.keys()]);
    for (const name of ["[Content_Types].xml", "xl/workbook.xml", "xl/media/image1.png"]) {
      expect(after.rawData(name).equals(reader.rawData(name))).toBe(true);
    }
    const { zip, out } = await contents(written);
    expect(out["xl/worksheets/sheet1.xml"]).toBe(sheet.toString("latin1"));
    expect(out["xl/workbook.xml"]).toBe(PARTS["xl/workbook.xml"]);
    expect(out["xl/media/image1.png"]).toBe(asText(PARTS["xl/media/image1.png"]));
    expect(zip.file("xl/media/image1.png").comment).toBe("图片注释");
  });

  it("删部件、加新部件（非 ASCII 名字）", async () => {
    const reader = memoryZipReader(await fixture());
    const path = outPath();
    const replace = new Map([["xl/新部件.xml", Buffer.from("<新/>")]]);
    writeZipFromReader(reader, path, { replace, remove: new Set(["xl/media/image1.png"]) });
    const { out } = await contents(readFileSync(path));
    expect(Object.keys(out).filter((name) => !name.endsWith("/"))).toEqual([
      "[Content_Types].xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/新部件.xml",
    ]);
    expect(Buffer.from(out["xl/新部件.xml"], "latin1").toString("utf8")).toBe("<新/>");
  });

  it("强制 zip64 时 JSZip 和读端都能读回", async () => {
    const reader = memoryZipReader(await fixture({ streamFiles: true }));
    const path = outPath();
    writeZipFromReader(reader, path, {
      replace: new Map([["xl/workbook.xml", Buffer.from("<workbook/>")]]),
      forceZip64: true,
    });
    const written = readFileSync(path);
    const { out } = await contents(written);
    expect(out["xl/workbook.xml"]).toBe("<workbook/>");
    expect(out["xl/worksheets/sheet1.xml"]).toBe(PARTS["xl/worksheets/sheet1.xml"]);
    const after = memoryZipReader(written);
    expect(after.read("xl/worksheets/sheet1.xml").toString("latin1")).toBe(PARTS["xl/worksheets/sheet1.xml"]);
    expect(after.entries.get("xl/workbook.xml").uncompressedSize).toBe("<workbook/>".length);
  });

  it("crc32 与标准值一致", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });
});
