import { describe, expect, it } from "vitest";

import type {
  XlsxBlockKey,
  XlsxCfHit,
  XlsxDxfStyle,
  XlsxSessionOpenResult,
} from "../../../generated/commands";
import { XlsxBlockCacheImpl } from "./blockCache";
import { cfHitAt, cfLookup } from "./blockCf";

const OPEN = { rev: 0 } as XlsxSessionOpenResult;
const SHEET = "1";
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 每次取块 rev + 1；cfFor(key, 第几次取) 决定块里的命中。 */
function cacheWith(cfFor: (key: XlsxBlockKey, call: number) => XlsxCfHit[]) {
  let calls = 0;
  return new XlsxBlockCacheImpl(OPEN, async (keys) => {
    calls += 1;
    const rev = calls;
    return {
      rev,
      blocks: keys.map((key) => ({
        key,
        rev,
        rows: [{ r: 1, cells: [{ c: 2, s: 0, t: "n" as const, v: "5", n: 5 }] }],
        cf: cfFor(key, rev),
      })),
    };
  });
}
const isFirst = (key: XlsxBlockKey) => key.br === 0 && key.bc === 0;

describe("cfHitAt", () => {
  it("块没到、块里没有命中都给 null", async () => {
    const cache = cacheWith((key) => (isFirst(key) ? [{ r: 1, c: 2, dxf: 0 }] : []));
    expect(cfHitAt(cache, SHEET, 1, 2)).toBeNull();
    cache.cell(SHEET, 1, 2);
    await flush();
    expect(cfHitAt(cache, SHEET, 1, 2)).toEqual({ r: 1, c: 2, dxf: 0 });
    expect(cfHitAt(cache, SHEET, 1, 3)).toBeNull();
    expect(cfHitAt(cache, "2", 1, 2)).toBeNull();
  });

  it("补丁重建块时 cf 跟着块走", async () => {
    const cache = cacheWith(() => [{ r: 1, c: 2, fill: "#FF0000" }]);
    cache.cell(SHEET, 1, 2);
    await flush();
    cache.applyPatches([{ sheetId: SHEET, r: 1, c: 2, s: 0, t: "n", v: "6", n: 6 }], 9);
    expect(cache.peekCell(SHEET, 1, 2)).toMatchObject({ v: "6" });
    expect(cfHitAt(cache, SHEET, 1, 2)).toEqual({ r: 1, c: 2, fill: "#FF0000" });
  });

  it("标旧后照旧显示，重取到新块就换成新命中（不留旧色块）", async () => {
    const cache = cacheWith((key, call) =>
      isFirst(key) && call === 1 ? [{ r: 1, c: 2, fill: "#FF0000" }] : [],
    );
    cache.cell(SHEET, 1, 2);
    await flush();
    cache.invalidate([{ sheetId: SHEET, br: 0, bc: 0 }]);
    expect(cfHitAt(cache, SHEET, 1, 2)).toEqual({ r: 1, c: 2, fill: "#FF0000" });
    cache.ensure(SHEET, { r0: 0, r1: 0, c0: 0, c1: 0 }, "none");
    await flush();
    expect(cfHitAt(cache, SHEET, 1, 2)).toBeNull();
  });

  it("cfLookup 绑定表和 dxfs", async () => {
    const cache = cacheWith(() => [{ r: 1, c: 2, dxf: 1 }]);
    const dxfs: XlsxDxfStyle[] = [
      { bold: null, italic: null, color: null, backgroundColor: "#FFC7CE" },
      { bold: true, italic: null, color: "#9C0006", backgroundColor: null },
    ];
    cache.cell(SHEET, 1, 2);
    await flush();
    const lookup = cfLookup(cache, SHEET, dxfs);
    expect(lookup.dxfs).toBe(dxfs);
    expect(lookup.hitAt(1, 2)).toEqual({ r: 1, c: 2, dxf: 1 });
    expect(lookup.hitAt(0, 0)).toBeNull();
  });
});
