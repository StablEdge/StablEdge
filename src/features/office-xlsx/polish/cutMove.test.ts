import { describe, expect, it } from "vitest";

import { XLSX_OP_MOVE_RANGE } from "./constants";
import { cutMovePlan } from "./cutMove";

const range = { r0: 1, c0: 0, r1: 2, c1: 1 };

describe("cutMovePlan", () => {
  it("ignores copy marks and missing marks", () => {
    expect(cutMovePlan(null, { sheetId: "1", row: 0, col: 0 })).toBeNull();
    expect(
      cutMovePlan({ sheetId: "1", range, cut: false }, { sheetId: "1", row: 0, col: 0 }),
    ).toBeNull();
  });

  it("builds a same-sheet move and selects a range of the source size", () => {
    expect(
      cutMovePlan({ sheetId: "1", range, cut: true }, { sheetId: "1", row: 4, col: 4 }),
    ).toEqual({
      ops: [{ kind: XLSX_OP_MOVE_RANGE, sheet_id: "1", source: "A2:B3", dest_cell: "E5" }],
      select: { r0: 4, c0: 4, r1: 5, c1: 5 },
    });
  });

  it("adds the destination sheet when pasting on another sheet", () => {
    const plan = cutMovePlan({ sheetId: "1", range, cut: true }, { sheetId: "2", row: 0, col: 2 });
    expect(plan?.ops).toEqual([
      {
        kind: XLSX_OP_MOVE_RANGE,
        sheet_id: "1",
        source: "A2:B3",
        dest_cell: "C1",
        dest_sheet_id: "2",
      },
    ]);
  });

  it("does nothing when pasting onto the source", () => {
    expect(
      cutMovePlan({ sheetId: "1", range, cut: true }, { sheetId: "1", row: 1, col: 0 })?.ops,
    ).toEqual([]);
  });
});
