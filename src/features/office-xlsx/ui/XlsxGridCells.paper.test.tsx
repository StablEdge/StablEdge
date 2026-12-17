// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { XLSX_CELL_SELECTED_BACKGROUND_COLOR } from "../constants";
import type { XlsxCell } from "../model/xlsxModel";
import { XlsxCellView } from "./XlsxGridCells";

const indexCss = readFileSync(join(__dirname, "../../../index.css"), "utf8");
const FILE_FILL = "#FFFF00";
const FILE_INK = "#595959";
const noop = () => undefined;

/** jsdom 会把颜色规范化成 rgb()，按同样的规则换算后再比。 */
function normalizedColor(color: string): string {
  const probe = document.createElement("div");
  probe.style.backgroundColor = color;
  return probe.style.backgroundColor;
}

function renderCell(cell: XlsxCell | null, selected = false): HTMLElement {
  const { container } = render(
    <XlsxCellView
      refId="B3"
      cell={cell}
      value={cell?.value ?? ""}
      editValue={cell?.value ?? ""}
      active={false}
      selected={selected}
      editing={false}
      gridColumn="3 / span 1"
      gridRow="4 / span 1"
      onBeginSelection={noop}
      onExtendSelection={noop}
      onEdit={noop}
      onCellChange={noop}
    />,
  );
  return container.querySelector("[data-xlsx-ref]") as HTMLElement;
}

function tokenValues(name: string): string[] {
  return [...indexCss.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].map((m) => m[1].trim());
}

describe("Excel 表格区按文档纸面渲染（11-22 深色下无填充格看不清）", () => {
  beforeEach(() => {
    document.documentElement.classList.add("dark");
    document.documentElement.dataset.theme = "dark";
  });
  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset.theme;
  });

  it("深色主题下无填充格取纸面底和纸面墨色，不取主题表面色", () => {
    const button = renderCell({ ref: "B3", value: "备注", style: { color: FILE_INK } });
    expect(button.className).toContain("bg-doc-paper");
    expect(button.className).toContain("text-doc-paper-ink");
    expect(button.className).toContain("border-doc-paper-gridline");
    expect(button.className).not.toMatch(/\bbg-surface\b|\btext-fg\b/);
    expect(button.style.backgroundColor).toBe("");
    expect(button.style.color).toBe(normalizedColor(FILE_INK));
  });

  it("有填充的格子仍按文件里的颜色显示", () => {
    const button = renderCell({ ref: "B3", value: "1", style: { backgroundColor: FILE_FILL } });
    expect(button.style.backgroundColor).toBe(normalizedColor(FILE_FILL));
  });

  it("空格子同样是纸面底", () => {
    expect(renderCell(null).className).toContain("bg-doc-paper");
  });

  it("选中格用纸面上的选区底色", () => {
    const button = renderCell({ ref: "B3", value: "x" }, true);
    expect(button.style.backgroundColor).toBe(XLSX_CELL_SELECTED_BACKGROUND_COLOR);
  });

  it("纸面 token 与选区底色在深浅主题里同值（不跟主题反转）", () => {
    for (const name of [
      "--doc-paper-bg",
      "--doc-paper-ink",
      "--doc-paper-gridline",
      "--doc-paper-hover",
      "--xlsx-cell-selected-bg",
      "--xlsx-cell-active-bg",
    ]) {
      const values = tokenValues(name);
      expect(values.length, name).toBeGreaterThanOrEqual(2);
      expect(new Set(values).size, name).toBe(1);
    }
    expect(tokenValues("--doc-paper-bg")[0]).toBe("#ffffff");
  });
});
