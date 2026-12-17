// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxGridAxes } from "./gridBridge";
import {
  bytesToBase64,
  checkImageFile,
  imageNameOf,
  insertImageOp,
  XLSX_IMAGE_MAX_BYTES,
  XLSX_IMAGE_MAX_MB,
} from "./insertImage";
import { insertImageFile, XLSX_INSERT_IMAGE_NOTICE } from "./insertImageFlow";
import { anchorToRect, type XlsxAxisLike, type XlsxObjectAnchorLike } from "./objectAnchor";

const uniform = (size: number): XlsxAxisLike => ({
  start: (i) => i * size,
  size: () => size,
  indexAt: (px) => Math.floor(px / size),
});
const AXES: XlsxGridAxes = { cols: uniform(64), rows: uniform(20) };
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const rectOf = (anchor: XlsxObjectAnchorLike) => anchorToRect(anchor, AXES.cols, AXES.rows);

function fakeApi(axes: XlsxGridAxes | null = AXES): XlsxGridApi {
  const root = { clientWidth: 1000, clientHeight: 600 } as HTMLElement;
  return {
    axes: () => axes,
    rootElement: () => root,
    bodyOrigin: () => ({ x: 40, y: 20 }),
  } as unknown as XlsxGridApi;
}

describe("checkImageFile", () => {
  it("accepts by mime or by extension when the type is empty", () => {
    expect(checkImageFile({ name: "a.png", type: "image/png", size: 10 })).toEqual({
      ok: true,
      mime: "image/png",
    });
    expect(checkImageFile({ name: "Photo.JPG", type: "", size: 10 })).toEqual({
      ok: true,
      mime: "image/jpeg",
    });
    expect(checkImageFile({ name: "b.webp", type: "", size: 10 })).toEqual({
      ok: true,
      mime: "image/webp",
    });
  });

  it("rejects other types and files over the limit", () => {
    expect(checkImageFile({ name: "a.svg", type: "image/svg+xml", size: 10 })).toEqual({
      ok: false,
      reason: "type",
    });
    expect(
      checkImageFile({ name: "a.png", type: "image/png", size: XLSX_IMAGE_MAX_BYTES + 1 }),
    ).toEqual({ ok: false, reason: "size" });
    expect(
      checkImageFile({ name: "a.png", type: "image/png", size: XLSX_IMAGE_MAX_BYTES }).ok,
    ).toBe(true);
  });
});

describe("helpers", () => {
  it("encodes bytes like btoa over the whole buffer", () => {
    expect(bytesToBase64(PNG_BYTES)).toBe("iVBORw0KGgo=");
    const big = new Uint8Array(0x8000 * 2 + 3).fill(65);
    expect(bytesToBase64(big)).toBe(btoa("A".repeat(big.length)));
  });

  it("uses the file base name as the picture name", () => {
    expect(imageNameOf("logo.final.png")).toBe("logo.final");
    expect(imageNameOf(".png")).toBe(".png");
    expect(imageNameOf("  ")).toBeUndefined();
  });

  it("anchors the picture at the active cell with its natural size", () => {
    const op = insertImageOp({
      sheetId: "1",
      active: { r: 2, c: 1 },
      natural: { w: 100, h: 50 },
      maxPx: { w: 1000, h: 1000 },
      axes: AXES,
      mediaBase64: "AA==",
      mime: "image/png",
      name: "logo",
    });
    expect(op).toMatchObject({ kind: "xlsx_insert_image", sheet_id: "1", name: "logo" });
    expect(op.anchor.from).toMatchObject({ col: 1, row: 2, colOffEmu: 0, rowOffEmu: 0 });
    expect(rectOf(op.anchor)).toEqual({ x: 64, y: 40, w: 100, h: 50 });
  });
});

describe("insertImageFile", () => {
  const file = (name: string, type: string, bytes: Uint8Array = PNG_BYTES) =>
    new File([bytes], name, { type });
  const measure = () => Promise.resolve({ w: 100, h: 50 });

  it("sends one op with the bytes and fits the picture into the visible area", async () => {
    const runOps = vi.fn(() => Promise.resolve());
    const outcome = await insertImageFile(file("logo.png", "image/png"), {
      api: fakeApi(),
      sheetId: "1",
      active: { r: 0, c: 0 },
      zoom: 1,
      runOps,
      measure: () => Promise.resolve({ w: 4000, h: 1000 }),
    });
    expect(outcome).toEqual({ ok: true });
    const [[ops]] = runOps.mock.calls as unknown as [
      [Array<{ media_base64: string; mime: string; anchor: XlsxObjectAnchorLike }>],
    ];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ media_base64: "iVBORw0KGgo=", mime: "image/png" });
    // 可视区 1000-40 = 960 宽，4000×1000 等比缩到 960×240。
    const rect = rectOf(ops[0].anchor);
    expect(rect.w).toBeCloseTo(960, 0);
    expect(rect.h).toBeCloseTo(240, 0);
  });

  it("reports type, size, not-ready and read failures without sending", async () => {
    const runOps = vi.fn(() => Promise.resolve());
    const base = { api: fakeApi(), sheetId: "1", active: { r: 0, c: 0 }, zoom: 1, runOps, measure };
    expect(await insertImageFile(file("a.svg", "image/svg+xml"), base)).toEqual({
      ok: false,
      notice: { key: XLSX_INSERT_IMAGE_NOTICE.TYPE },
    });
    const huge = {
      name: "a.png",
      type: "image/png",
      size: XLSX_IMAGE_MAX_BYTES + 1,
    } as unknown as File;
    expect(await insertImageFile(huge, base)).toEqual({
      ok: false,
      notice: { key: XLSX_INSERT_IMAGE_NOTICE.SIZE, params: { mb: XLSX_IMAGE_MAX_MB } },
    });
    expect(
      await insertImageFile(file("a.png", "image/png"), { ...base, api: fakeApi(null) }),
    ).toEqual({
      ok: false,
      notice: { key: XLSX_INSERT_IMAGE_NOTICE.NOT_READY },
    });
    expect(
      await insertImageFile(file("a.png", "image/png"), {
        ...base,
        measure: () => Promise.reject(new Error("decode")),
      }),
    ).toEqual({ ok: false, notice: { key: XLSX_INSERT_IMAGE_NOTICE.READ } });
    expect(runOps).not.toHaveBeenCalled();
  });

  it("selects the newly inserted picture once the layout shows it", async () => {
    const api = fakeApi();
    const dispatch = vi.fn();
    Object.assign(api, { sheetId: "1", dispatch });
    const layouts = [{ objects: [{ id: "d1#2" }] }, { objects: [{ id: "d1#2" }, { id: "d1#3" }] }];
    const layout = vi.fn(() => Promise.resolve(layouts.shift()));
    const outcome = await insertImageFile(file("a.png", "image/png"), {
      api,
      session: { layout } as never,
      sheetId: "1",
      active: { r: 0, c: 0 },
      zoom: 1,
      runOps: () => Promise.resolve(),
      measure,
    });
    expect(outcome).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledWith({ type: "selectObject", objectId: "d1#3" });
  });

  it("still succeeds without selecting when the layout can't be read", async () => {
    const api = fakeApi();
    const dispatch = vi.fn();
    Object.assign(api, { sheetId: "1", dispatch });
    const outcome = await insertImageFile(file("a.png", "image/png"), {
      api,
      session: { layout: () => Promise.reject(new Error("gone")) } as never,
      sheetId: "1",
      active: { r: 0, c: 0 },
      zoom: 1,
      runOps: () => Promise.resolve(),
      measure,
    });
    expect(outcome).toEqual({ ok: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("leaves runOps failures to the edit bar (no second notice)", async () => {
    const outcome = await insertImageFile(file("a.png", "image/png"), {
      api: fakeApi(),
      sheetId: "1",
      active: { r: 0, c: 0 },
      zoom: 1,
      runOps: () => Promise.reject(new Error("worker")),
      measure,
    });
    expect(outcome).toEqual({ ok: false, notice: null });
  });
});
