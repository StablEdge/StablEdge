import { describe, expect, it } from "vitest";

import { clearXlsxLegacyTab, setXlsxLegacyTab } from "./xlsxLegacyTabs";
import { isXlsxPathBacked } from "./xlsxPathBacked";

describe("isXlsxPathBacked", () => {
  it("只有开关开着且是 xlsx 才按路径加载", () => {
    expect(isXlsxPathBacked("D:\\a\\表.XLSX", true)).toBe(true);
    expect(isXlsxPathBacked("D:\\a\\b.docx", true)).toBe(false);
    expect(isXlsxPathBacked("D:\\a\\b.xlsx", false)).toBe(false);
  });

  it("切回旧编辑器的标签不再按路径加载，关掉记录后恢复", () => {
    const path = "D:\\a\\c.xlsx";
    setXlsxLegacyTab(path, "loading");
    expect(isXlsxPathBacked(path, true)).toBe(false);
    expect(isXlsxPathBacked("D:\\a\\d.xlsx", true)).toBe(true);
    clearXlsxLegacyTab(path);
    expect(isXlsxPathBacked(path, true)).toBe(true);
  });
});
