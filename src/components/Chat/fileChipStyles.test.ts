import { describe, expect, it } from "vitest";
import { coloredFileChipStyle } from "./fileChipStyles";

describe("coloredFileChipStyle", () => {
  it("derives file colors from the shared kind map", () => {
    expect(coloredFileChipStyle("report.pdf")).toEqual({
      backgroundColor: "#e5393510",
      borderColor: "#e5393530",
      color: "#e53935",
    });
  });

  it("uses the brand token for folders, independently of the file extension", () => {
    expect(coloredFileChipStyle("archive.zip", { isDirectory: true })).toEqual({
      backgroundColor: "color-mix(in srgb, var(--wna-primary) 6%, transparent)",
      borderColor: "color-mix(in srgb, var(--wna-primary) 19%, transparent)",
      color: "var(--wna-primary)",
    });
  });
});
