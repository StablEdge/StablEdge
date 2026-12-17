import { describe, it, expect } from "vitest";
import { isImageFile, isPreviewImageFile, resolveFileKind } from "./fileKindUtils";

/**
 * 多模态图片上传的前端"准入闸门"单测。
 *
 * 只有模型 image block 能接受（或 sidecar 能转码）的位图才会被 `useComposerHandlers` /
 * `UserMessageBubble` 放进 `imageAttachments`；svg / ico 本地仍按图片预览，但发送时走普通
 * @file chip（`<file:>` 标记 + 路径，模型用 text_file 读取），不进入多模态。
 */
describe("fileKindUtils image gate", () => {
  it("treats model-viewable raster extensions as image (case-insensitive)", () => {
    for (const name of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.bmp", "G.PNG"]) {
      expect(isImageFile(name)).toBe(true);
    }
  });

  it("keeps svg / ico out of the model image channel but previewable locally", () => {
    for (const name of ["g.svg", "Logo.SVG", "icon.Svg", "h.ico"]) {
      expect(isImageFile(name)).toBe(false);
      expect(isPreviewImageFile(name)).toBe(true);
      expect(resolveFileKind(name)).toBe("image");
    }
  });

  it("rejects non-image files (code/docs/archives/media)", () => {
    for (const name of ["a.ts", "b.pdf", "c.md", "d.zip", "e.mp4", "f.mp3", "g.txt", "noext"]) {
      expect(isImageFile(name)).toBe(false);
    }
  });

  it("only model images survive an imageAttachments-style filter", () => {
    const files = ["pic.png", "doc.pdf", "logo.svg", "main.ts", "clip.mp4"];
    const images = files.filter((n) => isImageFile(n));
    expect(images).toEqual(["pic.png"]);
  });

  it("resolveFileKind maps unknown extensions to generic", () => {
    expect(resolveFileKind("file.unknownext")).toBe("generic");
    expect(resolveFileKind("photo.png")).toBe("image");
  });
});
