import { describe, expect, it } from "vitest";
import type { ExternalEditor } from "../../generated/commands";
import { OPEN_CATEGORIES } from "../../components/editor/fileTypes";
import {
  categoryHasDangerous,
  choicesForCategory,
  choicesForExt,
  editorAccepts,
  extOffersHandler,
  extsOfCategory,
  filterCatalog,
  handlerProbeExtForCategory,
  normalizeExtQuery,
  overrideCount,
} from "./openWithCatalog";
import { emptyPrefs } from "./openWithPrefs";

const VSCODE = { id: "vscode", name: "VS Code", extensions: [] } as unknown as ExternalEditor;
const WORD = { id: "word", name: "Word", extensions: ["docx", "doc"] } as unknown as ExternalEditor;
const EDITORS = [VSCODE, WORD];

describe("catalog", () => {
  it("lists every registered extension under exactly one category", () => {
    const all = OPEN_CATEGORIES.flatMap(extsOfCategory);
    expect(new Set(all).size).toBe(all.length);
    expect(extsOfCategory("office")).toEqual(["docx", "pptx", "xlsx"]);
    expect(categoryHasDangerous("executable")).toBe(true);
    expect(categoryHasDangerous("office")).toBe(false);
  });

  it("matches external apps by extension; code editors only take text", () => {
    expect(editorAccepts(VSCODE, "ts")).toBe(true);
    expect(editorAccepts(VSCODE, "docx")).toBe(false);
    expect(editorAccepts(WORD, "docx")).toBe(true);
    expect(editorAccepts(WORD, "md")).toBe(false);
  });
});

describe("choices", () => {
  it("expands external apps per category and keeps the order of allowed kinds", () => {
    expect(choicesForCategory("office", EDITORS)).toEqual(["app", "external:word", "system"]);
    expect(choicesForCategory("text", EDITORS)).toEqual(["app", "external:vscode", "system"]);
    expect(choicesForCategory("executable", EDITORS)).toEqual(["reveal"]);
  });

  it("never offers the system app for dangerous extensions", () => {
    expect(choicesForExt("ps1", EDITORS)).toEqual(["app", "external:vscode", "reveal"]);
    expect(choicesForExt("py", EDITORS)).not.toContain("system");
    expect(choicesForExt("exe", EDITORS)).toEqual(["reveal"]);
  });

  it("keeps a saved app that is not detected right now, and a saved handler", () => {
    expect(choicesForExt("docx", [], "external:wps")).toEqual(["app", "external:wps", "system"]);
    expect(choicesForExt("pdf", [], "handler:tok")).toEqual(["app", "system", "handler:tok"]);
    expect(choicesForExt("pdf", [])).toEqual(["app", "system"]);
  });
});

describe("overrides and search", () => {
  it("counts extension rules per category, ignoring inherit", () => {
    const prefs = {
      ...emptyPrefs("windows"),
      exts: { docx: "system", xlsx: "inherit", md: "system" } as const,
    };
    expect(overrideCount(prefs, "office")).toBe(1);
    expect(overrideCount(prefs, "markdown")).toBe(1);
    expect(overrideCount(prefs, "pdf")).toBe(0);
  });

  it("filters categories by extension, tolerating a leading dot and case", () => {
    expect(normalizeExtQuery("  .DocX ")).toBe("docx");
    expect(filterCatalog(".DOCX")).toEqual([{ category: "office", exts: ["docx"] }]);
    expect(filterCatalog("")).toHaveLength(OPEN_CATEGORIES.length);
    expect(filterCatalog("zzz-none")).toEqual([]);
  });

  it('offers "choose another app" only where a chosen app is allowed', () => {
    expect(extOffersHandler("docx")).toBe(true);
    expect(extOffersHandler("ps1")).toBe(false);
    expect(extOffersHandler("exe")).toBe(false);
    expect(handlerProbeExtForCategory("script")).toBeNull();
    expect(handlerProbeExtForCategory("executable")).toBeNull();
    const probe = handlerProbeExtForCategory("office");
    expect(probe && extsOfCategory("office")).toContain(probe);
    expect(probe && extOffersHandler(probe)).toBe(true);
  });
});
