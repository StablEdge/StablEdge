import { describe, expect, it } from "vitest";
import {
  buildXlsxChangeSet,
  cellEditValue,
  cellRef,
  columnIndex,
  columnLabel,
  evaluateXlsxFormula,
  formatCellDisplay,
  getXlsxCell,
  parseCellRef,
  updateXlsxCell,
  type XlsxModel,
} from "./xlsxModel";

const baseModel: XlsxModel = {
  sheets: [
    {
      sheetId: "1",
      name: "Sheet1",
      rows: 2,
      cols: 2,
      cells: [
        { ref: "A1", value: "Name" },
        { ref: "B1", value: "Score" },
      ],
    },
  ],
};

describe("xlsxModel", () => {
  it("converts between column labels and indexes", () => {
    expect(columnLabel(0)).toBe("A");
    expect(columnLabel(25)).toBe("Z");
    expect(columnLabel(26)).toBe("AA");
    expect(columnIndex("AA")).toBe(26);
    expect(cellRef(2, 27)).toBe("AB3");
    expect(parseCellRef("AB3")).toEqual({ rowIndex: 2, colIndex: 27 });
  });

  it("updates existing cells and inserts new cells", () => {
    const changed = updateXlsxCell(baseModel, "1", "B1", "Points");
    const inserted = updateXlsxCell(changed, "1", "C3", "42");
    const sheet = inserted.sheets[0]!;
    expect(sheet.rows).toBe(3);
    expect(sheet.cols).toBe(3);
    expect(sheet.cells).toEqual([
      { ref: "A1", value: "Name" },
      { ref: "B1", value: "Points" },
      { ref: "C3", value: "42" },
    ]);
  });

  it("builds cell-level change sets", () => {
    const changed = updateXlsxCell(baseModel, "1", "B1", "Points");
    const inserted = updateXlsxCell(changed, "1", "A2", "Alice");
    expect(buildXlsxChangeSet(baseModel, inserted)).toEqual({
      doc_kind: "xlsx",
      ops: [
        { kind: "xlsx_set_cell_value", sheet_id: "1", cell: "B1", value: "Points" },
        { kind: "xlsx_set_cell_value", sheet_id: "1", cell: "A2", value: "Alice" },
      ],
    });
  });

  it("keeps formula display values separate from edit values", () => {
    const formulaModel: XlsxModel = {
      sheets: [
        {
          sheetId: "1",
          name: "Sheet1",
          rows: 1,
          cols: 2,
          cells: [{ ref: "B1", value: "6", formula: "SUM(A1:A3)" }],
        },
      ],
    };
    const cell = getXlsxCell(formulaModel.sheets[0]!, "B1");

    expect(cell?.value).toBe("6");
    expect(cellEditValue(cell)).toBe("=SUM(A1:A3)");
  });

  it("saves formula edits as formulas while preserving cached display values", () => {
    const formulaModel: XlsxModel = {
      sheets: [
        {
          sheetId: "1",
          name: "Sheet1",
          rows: 1,
          cols: 2,
          cells: [{ ref: "B1", value: "6", formula: "SUM(A1:A3)" }],
        },
      ],
    };
    const changed = updateXlsxCell(formulaModel, "1", "B1", "=SUM(A1:A4)");
    const changedCell = getXlsxCell(changed.sheets[0]!, "B1");

    expect(changedCell).toEqual({ ref: "B1", value: "6", formula: "SUM(A1:A4)" });
    expect(buildXlsxChangeSet(formulaModel, changed)).toEqual({
      doc_kind: "xlsx",
      ops: [{ kind: "xlsx_set_cell_value", sheet_id: "1", cell: "B1", value: "=SUM(A1:A4)" }],
    });
  });

  it("evaluates common aggregate formulas", () => {
    const numbers = updateXlsxCell(
      updateXlsxCell(updateXlsxCell(baseModel, "1", "A2", "10"), "1", "B2", "20"),
      "1",
      "C2",
      "30",
    );

    expect(evaluateXlsxFormula("SUM(A2:C2)", numbers.sheets[0]!)).toBe("60");
    expect(evaluateXlsxFormula("AVERAGE(A2:C2)", numbers.sheets[0]!)).toBe("20");
    expect(evaluateXlsxFormula("MAX(A2:C2)", numbers.sheets[0]!)).toBe("30");
    expect(evaluateXlsxFormula("MIN(A2:C2)", numbers.sheets[0]!)).toBe("10");
    expect(evaluateXlsxFormula("COUNT(A2:C2)", numbers.sheets[0]!)).toBe("3");
  });

  it("evaluates arithmetic formulas with cell references and aggregate functions", () => {
    const numbers = updateXlsxCell(
      updateXlsxCell(
        updateXlsxCell(
          updateXlsxCell(updateXlsxCell(baseModel, "1", "C5", "120"), "1", "D5", "135"),
          "1",
          "E5",
          "140",
        ),
        "1",
        "F5",
        "155",
      ),
      "1",
      "G5",
      "550",
    );

    expect(evaluateXlsxFormula("G5/SUM(C5:F5)", numbers.sheets[0]!)).toBe("1");
    expect(evaluateXlsxFormula("(C5+D5)/G5", numbers.sheets[0]!)).toBe("0.4636363636");
  });

  it("formats numeric display values by number format code", () => {
    expect(formatCellDisplay("4599", "#,##0")).toBe("4,599");
    expect(formatCellDisplay("1234567.891", "#,##0.00")).toBe("1,234,567.89");
    expect(formatCellDisplay("0.379", "0.0%")).toBe("37.9%");
    expect(formatCellDisplay("0.5", "0%")).toBe("50%");
    expect(formatCellDisplay("12.3", "0.00")).toBe("12.30");
  });

  it("keeps non-numeric values untouched", () => {
    expect(formatCellDisplay("hello", "#,##0")).toBe("hello");
    expect(formatCellDisplay("hello", "yyyy-mm-dd")).toBe("hello");
    expect(formatCellDisplay("4599", null)).toBe("4599");
    expect(formatCellDisplay("4599", "General")).toBe("4599");
    expect(formatCellDisplay("", "#,##0")).toBe("");
  });

  it("renders date serials by date format code", () => {
    expect(formatCellDisplay("45123", "yyyy-mm-dd")).toBe("2023-07-16");
    expect(formatCellDisplay("45821", "yyyy-mm-dd h:mm:ss")).toBe("2025-06-13 0:00:00");
    expect(formatCellDisplay("45123", "yyyy/m/d")).toBe("2023/7/16");
  });
});
