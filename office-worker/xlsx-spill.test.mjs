import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OFFICE_WORKER_ERROR } from "./worker-errors.mjs";
import {
  SPILL_MAX_BYTES,
  SPILL_SUBDIR,
  hasRoomFor,
  openFileSource,
  spillChunks,
  spillFilePath,
  spillSheetSource,
  spillToSource,
} from "./xlsx-spill.mjs";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-spill-test-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function* chunksOf(...parts) {
  for (const part of parts) yield typeof part === "string" ? Buffer.from(part) : part;
}

async function* failing() {
  yield Buffer.from("<row r=\"1\"/>");
  throw new Error("inflate failed");
}

describe("spillFilePath", () => {
  it("puts files under spill/ and keeps entry names out of the path", () => {
    const p = spillFilePath(tmpDir, "s-1", "../../evil/sheet1.xml");
    expect(path.dirname(p)).toBe(path.join(tmpDir, SPILL_SUBDIR));
    expect(path.basename(p)).toMatch(/^s-1-[0-9a-f]{24}\.xml$/);
    expect(spillFilePath(tmpDir, "s-1", "xl/worksheets/sheet1.xml")).not.toBe(spillFilePath(tmpDir, "s-1", "xl/worksheets/sheet2.xml"));
  });

  it("rejects unsafe session ids and a missing tmpDir", () => {
    expect(() => spillFilePath(tmpDir, "../x", "a")).toThrow(TypeError);
    expect(() => spillFilePath("", "s", "a")).toThrow(TypeError);
  });
});

describe("spill and read back", () => {
  it("writes chunks, reports offsets and serves slices from disk", async () => {
    const seen = [];
    const source = await spillToSource({
      tmpDir,
      sessionId: "s1",
      entryName: "xl/worksheets/sheet1.xml",
      chunks: chunksOf("<sheetData>", new Uint8Array([0x3c, 0x72, 0x2f, 0x3e]), "", "</sheetData>"),
      onChunk: (chunk, offset) => seen.push([chunk.length, offset]),
    });
    expect(seen).toEqual([
      [11, 0],
      [4, 11],
      [12, 15],
    ]);
    expect(source.byteLength).toBe(27);
    expect(source.slice(11, 15).toString()).toBe("<r/>");
    expect(source.slice(15).toString()).toBe("</sheetData>");
    expect(source.slice(20, 100).toString()).toBe("etData>");
    expect(source.slice(-5, 1).toString()).toBe("<");
    expect(source.slice(30, 40).length).toBe(0);
    source.close();
    source.close();
    expect(fs.existsSync(source.filePath)).toBe(false);
    expect(() => source.slice(0, 1)).toThrow();
  });

  it("removes the half-written file when the input fails", async () => {
    const filePath = spillFilePath(tmpDir, "s2", "sheet.xml");
    await expect(spillChunks(failing(), filePath)).rejects.toThrow("inflate failed");
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("opens an existing file as a source", () => {
    const filePath = path.join(tmpDir, "plain.xml");
    fs.writeFileSync(filePath, "abcdef");
    const source = openFileSource(filePath);
    expect(source.byteLength).toBe(6);
    expect(source.slice(2, 4).toString()).toBe("cd");
    source.close();
  });
});

describe("spillSheetSource", () => {
  const XML = '<worksheet><sheetData><row r="1"/></sheetData></worksheet>';
  const entry = { name: "xl/worksheets/sheet1.xml", uncompressedSize: XML.length };
  const session = () => ({ id: "xs-1", tmpDir, closed: false });
  // 批 1 的 zip.readStream 交付前的桩（A.8「11-19 15:4x」）。
  const readStreamStub = (buf) =>
    (async function* () {
      yield buf;
    })();

  it("spills the stream under tmpDir/spill and returns a closable source", async () => {
    const offsets = [];
    const source = await spillSheetSource(session(), entry, readStreamStub(Buffer.from(XML)), {
      onChunk: (_chunk, offset) => offsets.push(offset),
    });
    expect(offsets).toEqual([0]);
    expect(source.byteLength).toBe(XML.length);
    expect(path.dirname(source.filePath)).toBe(path.join(tmpDir, SPILL_SUBDIR));
    expect(source.slice(11, 22).toString()).toBe("<sheetData>");
    source.close();
    expect(fs.existsSync(source.filePath)).toBe(false);
  });

  it("refuses sheets over the on-disk limit or without a temp directory", async () => {
    const huge = { ...entry, uncompressedSize: SPILL_MAX_BYTES + 1 };
    await expect(spillSheetSource(session(), huge, readStreamStub(Buffer.alloc(0)))).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.XLSX_TOO_LARGE,
    });
    await expect(
      spillSheetSource({ id: "xs-1", closed: false }, entry, readStreamStub(Buffer.from(XML))),
    ).rejects.toMatchObject({ code: OFFICE_WORKER_ERROR.XLSX_TOO_LARGE });
  });

  it("reports TOO_LARGE when free space is short, before writing anything", async () => {
    vi.spyOn(fs, "statfsSync").mockReturnValue({ bavail: 1, bsize: 1 });
    await expect(spillSheetSource(session(), entry, readStreamStub(Buffer.from(XML)))).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.XLSX_TOO_LARGE,
    });
    expect(fs.readdirSync(path.join(tmpDir, SPILL_SUBDIR))).toEqual([]);
  });

  it("maps a disk-full write error to TOO_LARGE and leaves no half file", async () => {
    async function* diskFull() {
      yield Buffer.from("<worksheet>");
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    }
    await expect(spillSheetSource(session(), entry, diskFull())).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.XLSX_TOO_LARGE,
    });
    expect(fs.readdirSync(path.join(tmpDir, SPILL_SUBDIR))).toEqual([]);
  });

  it("passes stream errors through unchanged", async () => {
    await expect(spillSheetSource(session(), entry, failing())).rejects.toThrow("inflate failed");
  });

  it("deletes the file and reports SESSION_GONE when the session closed meanwhile", async () => {
    const s = session();
    async function* closesMidway() {
      yield Buffer.from(XML);
      s.closed = true;
    }
    await expect(spillSheetSource(s, entry, closesMidway())).rejects.toMatchObject({
      code: OFFICE_WORKER_ERROR.XLSX_SESSION_GONE,
    });
    expect(fs.readdirSync(path.join(tmpDir, SPILL_SUBDIR))).toEqual([]);
  });
});

describe("hasRoomFor", () => {
  it("accepts small sizes and refuses absurd ones", () => {
    expect(hasRoomFor(tmpDir, 1)).toBe(true);
    expect(hasRoomFor(tmpDir, Number.MAX_SAFE_INTEGER)).toBe(typeof fs.statfsSync !== "function");
  });
});
