import { describe, expect, it } from "vitest";
import { colorScaleColor, conditionalStyleMap } from "./xlsxConditional";
import type { XlsxSheet } from "../model/xlsxModel";

function sheetWith(conditionalFormats: XlsxSheet["conditionalFormats"]): XlsxSheet {
  return {
    sheetId: "s1",
    name: "Sheet1",
    rows: 10,
    cols: 3,
    cells: [],
    conditionalFormats,
  };
}

describe("conditionalStyleMap", () => {
  it("renders data bars proportional to the value within the range", () => {
    const sheet = sheetWith([{ sqref: "A1:A3", kind: "data_bar", color: "#70AD47" }]);
    const values = new Map([
      ["A1", "0"],
      ["A2", "50"],
      ["A3", "100"],
    ]);
    const styles = conditionalStyleMap(sheet, values);
    expect(styles.get("A1")?.backgroundImage).toContain("10%");
    expect(styles.get("A2")?.backgroundImage).toContain("55%");
    expect(styles.get("A3")?.backgroundImage).toContain("100%");
  });

  it("skips blank and non-numeric cells", () => {
    const sheet = sheetWith([{ sqref: "A1:A3", kind: "data_bar", color: "#70AD47" }]);
    const values = new Map([
      ["A1", "12"],
      ["A2", "abc"],
    ]);
    const styles = conditionalStyleMap(sheet, values);
    expect(styles.has("A2")).toBe(false);
    expect(styles.has("A3")).toBe(false);
  });

  it("applies color scale endpoints and midpoint", () => {
    const sheet = sheetWith([
      { sqref: "B1:B3", kind: "color_scale", colors: ["#F8696B", "#FFEB84", "#63BE7B"] },
    ]);
    const values = new Map([
      ["B1", "1"],
      ["B2", "2"],
      ["B3", "3"],
    ]);
    const styles = conditionalStyleMap(sheet, values);
    expect(styles.get("B1")?.backgroundColor).toBe("rgb(248, 105, 107)");
    expect(styles.get("B2")?.backgroundColor).toBe("rgb(255, 235, 132)");
    expect(styles.get("B3")?.backgroundColor).toBe("rgb(99, 190, 123)");
  });

  it("applies dxf styles for cell_style rules by hit refs", () => {
    const sheet = sheetWith([
      {
        sqref: "K2:K4",
        kind: "cell_style",
        refs: ["K3", "K4"],
        dxf: { bold: true, color: "#006100", backgroundColor: "#C6EFCE" },
      },
    ]);
    const styles = conditionalStyleMap(sheet, new Map());
    expect(styles.get("K3")).toMatchObject({
      backgroundColor: "#C6EFCE",
      color: "#006100",
      fontWeight: 700,
    });
    expect(styles.has("K2")).toBe(false);
  });

  it("supports multiple ranges in one sqref", () => {
    const sheet = sheetWith([{ sqref: "A1:A2 C1:C2", kind: "data_bar", color: "#5B9BD5" }]);
    const values = new Map([
      ["A1", "1"],
      ["A2", "2"],
      ["C1", "5"],
      ["C2", "10"],
    ]);
    const styles = conditionalStyleMap(sheet, values);
    expect(styles.has("A1")).toBe(true);
    expect(styles.has("C2")).toBe(true);
    expect(styles.has("B1")).toBe(false);
  });
});

describe("colorScaleColor", () => {
  it("interpolates linearly between two stops", () => {
    expect(colorScaleColor(["#000000", "#ffffff"], 0.5)).toBe("rgb(128, 128, 128)");
  });

  it("returns null when fewer than two colors", () => {
    expect(colorScaleColor(["#000000"], 0.5)).toBeNull();
  });
});
