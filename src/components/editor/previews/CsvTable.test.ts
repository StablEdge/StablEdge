import { describe, expect, it } from "vitest";
import { parseCsv } from "./csvParse";

describe("parseCsv", () => {
  it("parses a simple grid", () => {
    expect(parseCsv("a,b,c\n1,2,3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("handles quoted fields with commas and escaped quotes", () => {
    expect(parseCsv('name,note\n"Doe, John","say ""hi"""')).toEqual([
      ["name", "note"],
      ["Doe, John", 'say "hi"'],
    ]);
  });

  it("handles CRLF line endings and trailing newline", () => {
    expect(parseCsv("x,y\r\n1,2\r\n")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
  });

  it("supports newlines inside quoted fields", () => {
    expect(parseCsv('a,b\n"line1\nline2",z')).toEqual([
      ["a", "b"],
      ["line1\nline2", "z"],
    ]);
  });
});
