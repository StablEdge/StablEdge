import { describe, expect, it } from "vitest";
import { buildReadSummary } from "./ToolCallCards";

describe("buildReadSummary", () => {
  it("returns file name with line range", () => {
    expect(buildReadSummary('{"path":"src/a.ts","offset":9,"limit":20}').label).toBe("a.ts L10-29");
  });

  it("infers line range from read output when available", () => {
    expect(buildReadSummary('{"path":"C:\\\\x\\\\b.py"}', "4|a\n5|b").label).toBe("b.py L4-5");
  });

  it("falls back to one-line range when only offset given", () => {
    expect(buildReadSummary('{"path":"a.txt","offset":5}').label).toBe("a.txt L6-6");
  });
});
