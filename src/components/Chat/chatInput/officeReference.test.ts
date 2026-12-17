import { describe, expect, it } from "vitest";
import {
  buildOfficeReference,
  formatOfficeLocator,
  parseOfficeRefMarker,
  serializeOfficeRefMarker,
} from "./officeReference";

describe("officeReference", () => {
  it("round-trips an office marker", () => {
    const ref = buildOfficeReference({
      absPath: "C:\\repo\\docs\\demo.xlsx",
      workspaceRoot: "C:\\repo",
      kind: "xlsx",
      text: "A\tB",
      locator: {
        kind: "xlsx",
        sheetId: "1",
        sheetName: "Sheet1",
        mode: "range",
        startRow: 2,
        startCol: 1,
        endRow: 3,
        endCol: 2,
      },
    });

    const parsed = parseOfficeRefMarker(serializeOfficeRefMarker(ref));
    expect(parsed?.kind).toBe("xlsx");
    expect(parsed?.path).toBe("docs/demo.xlsx");
    expect(parsed?.label).toBe("Sheet1 A2:B3");
    expect(parsed?.locator).toEqual(ref.locator);
  });

  it("keeps the selected shape ids of a pptx locator through the marker", () => {
    const ref = buildOfficeReference({
      absPath: "C:\\repo\\docs\\deck.pptx",
      workspaceRoot: "C:\\repo",
      kind: "pptx",
      text: "Title",
      label: "第 3 页 · 2 个对象",
      locator: { kind: "pptx", slideIndex: 2, shapeIds: ["4", "7"] },
    });

    const parsed = parseOfficeRefMarker(serializeOfficeRefMarker(ref));
    expect(parsed?.label).toBe("第 3 页 · 2 个对象");
    expect(parsed?.locator).toEqual({ kind: "pptx", slideIndex: 2, shapeIds: ["4", "7"] });
  });

  it("formats Excel locator labels", () => {
    expect(
      formatOfficeLocator({
        kind: "xlsx",
        sheetId: "1",
        sheetName: "Sheet1",
        mode: "cell",
        startRow: 2,
        startCol: 3,
        endRow: 2,
        endCol: 3,
      }),
    ).toBe("Sheet1 C2");
    expect(
      formatOfficeLocator({
        kind: "xlsx",
        sheetId: "1",
        sheetName: "Sheet1",
        mode: "row",
        startRow: 4,
        startCol: 1,
        endRow: 4,
        endCol: 10,
      }),
    ).toBe("Sheet1 第4行");
    expect(
      formatOfficeLocator({
        kind: "xlsx",
        sheetId: "1",
        sheetName: "Sheet1",
        mode: "column",
        startRow: 1,
        startCol: 5,
        endRow: 20,
        endCol: 5,
      }),
    ).toBe("Sheet1 E列");
  });
});
