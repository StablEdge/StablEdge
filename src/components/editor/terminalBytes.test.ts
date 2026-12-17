import { describe, expect, it } from "vitest";
import { stripCursorPositionReports } from "./terminalBytes";

describe("stripCursorPositionReports", () => {
  it("drops replayed cursor position reports but keeps keystrokes", () => {
    expect(stripCursorPositionReports("\x1b[1;1R")).toBe("");
    expect(stripCursorPositionReports("\x1b[12;40Rls\r")).toBe("ls\r");
    expect(stripCursorPositionReports("\x1b[A\r")).toBe("\x1b[A\r");
  });
});
