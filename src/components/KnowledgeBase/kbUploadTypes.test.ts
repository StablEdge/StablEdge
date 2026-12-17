import { describe, expect, it } from "vitest";
import { classifyKbUpload } from "./kbUploadTypes";

describe("classifyKbUpload", () => {
  it("accepts extractable formats regardless of case", () => {
    expect(classifyKbUpload("notes.MD")).toEqual({ kind: "ok" });
    expect(classifyKbUpload("合同.docx")).toEqual({ kind: "ok" });
    expect(classifyKbUpload("scan.pdf")).toEqual({ kind: "ok" });
  });

  it("leaves extensionless and dotfiles to content sniffing", () => {
    expect(classifyKbUpload("LICENSE")).toEqual({ kind: "ok" });
    expect(classifyKbUpload(".env")).toEqual({ kind: "ok" });
  });

  it("points recognised office formats at a conversion", () => {
    expect(classifyKbUpload("budget.xlsx")).toEqual({ kind: "convert", ext: ".xlsx" });
    expect(classifyKbUpload("deck.PPTX")).toEqual({ kind: "convert", ext: ".pptx" });
  });

  it("rejects everything else before it is uploaded", () => {
    expect(classifyKbUpload("photo.png")).toEqual({ kind: "unsupported", ext: ".png" });
  });
});
