// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { XLSX_ZOOM_MEMORY_MAX_ENTRIES } from "./constants";
import { loadZoom, saveZoom } from "./zoomMemory";

const KEY = STORAGE_KEY.SE_XLSX_ZOOM_V1;

beforeEach(() => {
  scopedLocalStorage.removeItem(KEY);
});

describe("zoomMemory", () => {
  it("returns 100% for files never zoomed", () => {
    expect(loadZoom("D:/a.xlsx")).toBe(1);
  });

  it("remembers per file and clamps the value", () => {
    saveZoom("D:/a.xlsx", 1.5);
    saveZoom("D:/b.xlsx", 9);
    expect(loadZoom("D:/a.xlsx")).toBe(1.5);
    expect(loadZoom("D:/b.xlsx")).toBe(4);
  });

  it("drops the entry when zoom goes back to 100%", () => {
    saveZoom("D:/a.xlsx", 2);
    saveZoom("D:/a.xlsx", 1);
    expect(scopedLocalStorage.getItem(KEY)).toBeNull();
  });

  it("keeps only the most recently used entries", () => {
    for (let i = 0; i <= XLSX_ZOOM_MEMORY_MAX_ENTRIES; i += 1) saveZoom(`f${i}.xlsx`, 2, i);
    expect(loadZoom("f0.xlsx")).toBe(1);
    expect(loadZoom(`f${XLSX_ZOOM_MEMORY_MAX_ENTRIES}.xlsx`)).toBe(2);
    expect(Object.keys(JSON.parse(scopedLocalStorage.getItem(KEY) ?? "{}"))).toHaveLength(
      XLSX_ZOOM_MEMORY_MAX_ENTRIES,
    );
  });

  it("ignores corrupt storage", () => {
    scopedLocalStorage.setItem(KEY, "{not json");
    expect(loadZoom("D:/a.xlsx")).toBe(1);
    scopedLocalStorage.setItem(KEY, JSON.stringify({ "D:/a.xlsx": { zoom: "big" } }));
    expect(loadZoom("D:/a.xlsx")).toBe(1);
  });
});
