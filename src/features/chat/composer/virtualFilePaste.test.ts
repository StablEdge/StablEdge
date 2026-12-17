import { describe, expect, it } from "vitest";
import { toVirtualPasteOutcome } from "./virtualFilePaste";

const STORED = {
  id: "tf-1",
  name: "report.docx",
  size: 2048,
  stored_path: "D:/managed/thread-1/in/tf-1.docx",
  is_image: false,
  thumbnail_data_url: "",
};

describe("toVirtualPasteOutcome", () => {
  it("把宿主存好的文件转成附件，缩略图空串记为无", () => {
    const outcome = toVirtualPasteOutcome({ found: true, files: [STORED], skipped: [] }, true);
    expect(outcome).toEqual({
      found: true,
      needsNotice: false,
      files: [
        {
          id: "tf-1",
          name: "report.docx",
          size: 2048,
          path: "D:/managed/thread-1/in/tf-1.docx",
          isDirectory: false,
          thumbnailUrl: undefined,
        },
      ],
    });
  });

  it("有被跳过的文件时存好的照常落附件，同时要提示", () => {
    const outcome = toVirtualPasteOutcome(
      { found: true, files: [STORED], skipped: ["too_large"] },
      false,
    );
    expect(outcome.files).toHaveLength(1);
    expect(outcome.needsNotice).toBe(true);
  });

  it("找到虚拟文件但一个都没存成时提示", () => {
    const outcome = toVirtualPasteOutcome({ found: true, files: [], skipped: [] }, false);
    expect(outcome).toEqual({ found: true, files: [], needsNotice: true });
  });

  it("形状不对的条目丢弃并提示", () => {
    const outcome = toVirtualPasteOutcome(
      { found: true, files: [STORED, { ...STORED, stored_path: "" }, { id: "x" }], skipped: [] },
      false,
    );
    expect(outcome.files.map((f) => f.id)).toEqual(["tf-1"]);
    expect(outcome.needsNotice).toBe(true);
  });

  it("没有虚拟文件：WebView 看到了文件才提示", () => {
    expect(toVirtualPasteOutcome({ found: false, files: [], skipped: [] }, true)).toEqual({
      found: false,
      files: [],
      needsNotice: true,
    });
    expect(toVirtualPasteOutcome({ found: false }, false).needsNotice).toBe(false);
  });

  it("非对象 / null 按没找到处理", () => {
    expect(toVirtualPasteOutcome(null, false)).toEqual({
      found: false,
      files: [],
      needsNotice: false,
    });
    expect(toVirtualPasteOutcome("found", true).found).toBe(false);
  });
});
