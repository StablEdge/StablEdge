import type { TFunction } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxBlockCell, XlsxSheetObject } from "../../../generated/commands";
import { BLOCK_PENDING } from "../data/blockCacheTypes";
import {
  XlsxAnnouncer,
  describeCell,
  describeEdit,
  describeObject,
  rangeLabel,
} from "./xlsxAnnounce";

/** 假 t：返回「键|参数」，用例只断言键和参数，不断言界面文案。 */
const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}|${JSON.stringify(options)}` : key) as unknown as TFunction;

const DELAY = 200;

describe("XlsxAnnouncer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces: only the last cell within the window is announced", () => {
    const emit = vi.fn();
    const announcer = new XlsxAnnouncer(emit, DELAY);
    announcer.push("cell", "A1");
    vi.advanceTimersByTime(DELAY - 1);
    announcer.push("cell", "A2");
    vi.advanceTimersByTime(DELAY - 1);
    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("A2");
  });

  it("joins kinds in sheet → edit → object → cell order", () => {
    const emit = vi.fn();
    const announcer = new XlsxAnnouncer(emit, DELAY);
    announcer.push("cell", "C");
    announcer.push("edit", "E");
    announcer.push("sheet", "S");
    vi.advanceTimersByTime(DELAY);
    expect(emit).toHaveBeenCalledWith("S E C");
  });

  it("dispose drops pending parts", () => {
    const emit = vi.fn();
    const announcer = new XlsxAnnouncer(emit, DELAY);
    announcer.push("cell", "A1");
    announcer.dispose();
    vi.advanceTimersByTime(DELAY * 2);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("describeCell", () => {
  const cell = (patch: Partial<XlsxBlockCell>): XlsxBlockCell => ({
    c: 1,
    s: 0,
    t: "n",
    v: "",
    ...patch,
  });

  it("waits while the block is pending", () => {
    expect(describeCell(t, { row: 0, col: 0 }, BLOCK_PENDING, undefined)).toBeNull();
  });

  it("reads address and value", () => {
    expect(describeCell(t, { row: 1, col: 1 }, cell({ v: "42" }), undefined)).toBe(
      'office.xlsxPolish.a11y.cell|{"ref":"B2","value":"42"}',
    );
  });

  it("adds the formula with a leading =", () => {
    const text = describeCell(t, { row: 3, col: 0 }, cell({ v: "6", f: "SUM(A1:A3)" }), undefined);
    expect(text).toBe(
      'office.xlsxPolish.a11y.cellFormula|{"ref":"A4","value":"6","formula":"=SUM(A1:A3)"}',
    );
  });

  it("says blank for missing or empty cells, and appends a multi-cell range", () => {
    expect(describeCell(t, { row: 0, col: 2 }, null, undefined)).toBe(
      'office.xlsxPolish.a11y.cellEmpty|{"ref":"C1"}',
    );
    const range = { r0: 0, c0: 0, r1: 2, c1: 1 };
    expect(describeCell(t, { row: 0, col: 0 }, null, range)).toBe(
      'office.xlsxPolish.a11y.cellEmpty|{"ref":"A1"} office.xlsxPolish.a11y.range|{"range":"A1:B3"}',
    );
  });
});

describe("rangeLabel", () => {
  it("is null for a single cell", () => {
    expect(rangeLabel({ r0: 4, c0: 4, r1: 4, c1: 4 })).toBeNull();
    expect(rangeLabel(undefined)).toBeNull();
  });
});

describe("describeObject / describeEdit", () => {
  const base = { id: "o1", kind: "picture", name: "Picture 1", altText: null } as XlsxSheetObject;

  it("prefers alt text over the object name", () => {
    expect(describeObject(t, { ...base, altText: "Logo" })).toBe(
      'office.xlsxPolish.a11y.object|{"kind":"office.xlsxPolish.a11y.kind.picture","name":"Logo"}',
    );
    expect(describeObject(t, base)).toContain('"name":"Picture 1"');
  });

  it("falls back to the kind only when unnamed", () => {
    expect(describeObject(t, { ...base, kind: "chart", name: " " })).toBe(
      'office.xlsxPolish.a11y.objectUnnamed|{"kind":"office.xlsxPolish.a11y.kind.chart"}',
    );
  });

  it("announces entering and leaving edit mode", () => {
    expect(describeEdit(t, { row: 0, col: 0 })).toBe(
      'office.xlsxPolish.a11y.editStart|{"ref":"A1"}',
    );
    expect(describeEdit(t, null)).toBe("office.xlsxPolish.a11y.editEnd");
  });
});
