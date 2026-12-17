import { describe, expect, it } from "vitest";
import type { XlsxCellStyle } from "../../../generated/commands";
import {
  freezeMenu,
  moreMenu,
  normalizeHex,
  numFmtCode,
  numFmtIdOf,
  pushRecentColor,
  rangesCellCount,
  sampleCells,
  themeShades,
  toolbarStyleOf,
  XLSX_RECENT_COLORS_MAX,
  type XlsxNumFmtId,
} from "./toolbarModel";
import { XLSX_MENU_DIVIDER, type XlsxMenuEntry, type XlsxMenuItem } from "./toolTypes";

const style = (patch: Partial<XlsxCellStyle>): XlsxCellStyle =>
  ({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    wrapText: false,
    horizontalAlign: null,
    verticalAlign: null,
    fontFamily: null,
    fontSize: null,
    color: null,
    backgroundColor: null,
    border: null,
    ...patch,
  }) as unknown as XlsxCellStyle;
const defaults = { family: "Calibri", sizePt: 11 };
const localized = (id: XlsxNumFmtId) => `L:${id}`;
const items = (entries: XlsxMenuEntry[]) =>
  entries.filter((e): e is XlsxMenuItem => e !== XLSX_MENU_DIVIDER);

describe("toolbarStyleOf", () => {
  it("highlights only when every sampled cell agrees", () => {
    const s = toolbarStyleOf(
      [style({ bold: true }), style({ bold: true, italic: true })],
      defaults,
    );
    expect(s.bold).toBe(true);
    expect(s.italic).toBe(false);
  });

  it("falls back to the default font and reports mixed values as null", () => {
    expect(toolbarStyleOf([style({})], defaults)).toMatchObject({
      fontName: "Calibri",
      fontSize: 11,
      hAlign: "general",
      numFmt: "",
    });
    const mixed = toolbarStyleOf([style({ fontSize: 11 }), style({ fontSize: 14 })], defaults);
    expect(mixed.fontSize).toBeNull();
    expect(mixed.fontName).toBe("Calibri");
  });

  it("treats General and no format as the same", () => {
    const s = toolbarStyleOf([style({ numberFormat: "General" }), style({})], defaults);
    expect(s.numFmt).toBe("");
  });

  it("is all-off for an empty sample", () => {
    expect(toolbarStyleOf([], defaults).bold).toBe(false);
  });
});

describe("sampleCells / rangesCellCount", () => {
  it("puts the active cell first and stops at the limit", () => {
    const cells = sampleCells({ r0: 0, c0: 0, r1: 9, c1: 9 }, { row: 5, col: 5 }, 4);
    expect(cells).toEqual([
      { row: 5, col: 5 },
      { row: 0, col: 0 },
      { row: 0, col: 1 },
      { row: 0, col: 2 },
    ]);
  });

  it("counts cells across blocks", () => {
    expect(
      rangesCellCount([
        { r0: 0, c0: 0, r1: 1, c1: 1 },
        { r0: 4, c0: 4, r1: 4, c1: 6 },
      ]),
    ).toBe(7);
  });
});

describe("number formats", () => {
  it("uses fixed codes where they do not depend on locale", () => {
    expect(numFmtCode("percent", localized)).toBe("0.00%");
    expect(numFmtCode("text", localized)).toBe("@");
    expect(numFmtCode("currency", localized)).toBe("L:currency");
  });

  it("maps a code back to its preset, or null for custom codes", () => {
    expect(numFmtIdOf("", localized)).toBe("general");
    expect(numFmtIdOf("0.00", localized)).toBe("number");
    expect(numFmtIdOf("L:date", localized)).toBe("date");
    expect(numFmtIdOf("0.000", localized)).toBeNull();
  });
});

describe("colors", () => {
  it("normalizes hex input", () => {
    expect(normalizeHex("#aabbcc")).toBe("AABBCC");
    expect(normalizeHex(" 0070c0 ")).toBe("0070C0");
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex("#abc")).toBeNull();
  });

  it("gives five distinct shades per theme color", () => {
    for (const hex of ["FFFFFF", "000000", "4472C4"]) {
      const shades = themeShades(hex);
      expect(shades).toHaveLength(5);
      expect(new Set(shades).size).toBe(5);
      expect(shades.every((s) => /^[0-9A-F]{6}$/.test(s))).toBe(true);
    }
  });

  it("keeps recent colors unique, newest first, capped", () => {
    let list: string[] = [];
    for (let i = 0; i < 10; i += 1) list = pushRecentColor(list, `00000${i}`);
    list = pushRecentColor(list, "000005");
    expect(list).toHaveLength(XLSX_RECENT_COLORS_MAX);
    expect(list[0]).toBe("000005");
    expect(list.filter((c) => c === "000005")).toHaveLength(1);
  });
});

describe("toolbar menus", () => {
  it("checks the current freeze choice and disables unfreeze when nothing is frozen", () => {
    const entries = items(freezeMenu({ row: 0, col: 0 }, "none"));
    expect(entries.find((e) => e.id === "freeze-panes")?.disabled).toBe(true);
    expect(entries.find((e) => e.id === "freeze-none")?.disabled).toBe(true);
    const frozen = items(freezeMenu({ row: 2, col: 1 }, "firstRow"));
    expect(frozen.find((e) => e.id === "freeze-firstRow")?.checked).toBe(true);
    expect(frozen.find((e) => e.id === "freeze-panes")?.checked).toBe(false);
  });

  it("groups sort / freeze / insert / delete under More", () => {
    const entries = items(moreMenu({ r0: 1, c0: 1, r1: 2, c1: 2 }, { row: 1, col: 1 }, "none"));
    expect(entries.map((e) => e.id)).toEqual([
      "more-sort",
      "more-freeze",
      "more-insert",
      "more-delete",
    ]);
    expect(entries.every((e) => (e.children?.length ?? 0) > 0)).toBe(true);
  });
});
