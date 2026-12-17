import { describe, expect, it } from "vitest";

import { classifyFileKind } from "./fileKind";

describe("classifyFileKind", () => {
  it("opens docx files in the office editor workspace", () => {
    expect(classifyFileKind("D:/work/report.docx")).toBe("office");
  });

  it("keeps legacy doc files unsupported", () => {
    expect(classifyFileKind("D:/work/legacy.doc")).toBe("unsupported");
  });

  it("opens PDF files in the editor preview", () => {
    expect(classifyFileKind("D:/work/report.PDF")).toBe("pdf");
  });

  it("opens svg as text so the source stays editable", () => {
    expect(classifyFileKind("D:/work/logo.svg")).toBe("text");
    expect(classifyFileKind("D:/work/Logo.SVG")).toBe("text");
    expect(classifyFileKind("D:/work/photo.png")).toBe("image");
  });

  it("keeps NumPy arrays out of the text editor", () => {
    expect(classifyFileKind("D:/work/group_src_S.npy")).toBe("unsupported");
    expect(classifyFileKind("D:/work/archive.NPZ")).toBe("unsupported");
  });
});
