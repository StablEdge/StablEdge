import { describe, expect, it } from "vitest";
import { MAX_DATA_URL_BYTES } from "../../../components/editor/constants";
import { WEB_PLAYABLE_VIDEO_EXTS } from "../../../components/editor/fileTypes";
import { isInAppVideoExt } from "../../open-with/openChoices";
import { MEDIA_SAVE_FILTERS, MEDIA_VIDEO_MAX_BYTES } from "./mediaViewerConstants";
import { exceedsInlineLimit } from "./useVideoBlobUrl";
import {
  baseName,
  extractContentImages,
  mediaKindOfPath,
  resolveImageSource,
  sourceKeyOf,
} from "./mediaSource";

describe("mediaSource", () => {
  it("normalizes path keys across separators and case, keeps URLs verbatim", () => {
    expect(sourceKeyOf({ path: "D:\\Pics\\A.PNG" })).toBe(sourceKeyOf({ path: "d:/pics/a.png" }));
    expect(sourceKeyOf({ src: "blob:abc" })).toBe("src:blob:abc");
    expect(baseName("D:\\x\\y\\cat.png")).toBe("cat.png");
  });

  it("classifies images and web-playable videos only", () => {
    expect(mediaKindOfPath("D:/a.png")).toBe("image");
    expect(mediaKindOfPath("D:/a.svg")).toBe("image");
    expect(mediaKindOfPath("D:/a.mp4")).toBe("video");
    expect(mediaKindOfPath("D:/a.mkv")).toBeNull();
    expect(mediaKindOfPath("D:/a.mp3")).toBeNull();
    expect(mediaKindOfPath("D:/a.docx")).toBeNull();
  });

  it("shares one web-playable video source with open-with and the save filter", () => {
    for (const ext of ["mp4", "webm", "mkv", "mp3", "png"]) {
      expect(isInAppVideoExt(ext)).toBe(mediaKindOfPath(`D:/a.${ext}`) === "video");
      expect(WEB_PLAYABLE_VIDEO_EXTS.has(ext)).toBe(isInAppVideoExt(ext));
    }
    expect(new Set(MEDIA_SAVE_FILTERS.video[0].extensions)).toEqual(WEB_PLAYABLE_VIDEO_EXTS);
  });

  it("caps in-app video at the data URL read limit", () => {
    expect(MEDIA_VIDEO_MAX_BYTES).toBe(MAX_DATA_URL_BYTES);
    expect(exceedsInlineLimit(MEDIA_VIDEO_MAX_BYTES)).toBe(false);
    expect(exceedsInlineLimit(MEDIA_VIDEO_MAX_BYTES + 1)).toBe(true);
  });

  it("rejects unsafe schemes and resolves local sources", () => {
    expect(resolveImageSource("javascript:alert(1)")).toEqual({});
    expect(resolveImageSource("http://x/a.png")).toEqual({});
    expect(resolveImageSource("  ")).toEqual({});
    expect(resolveImageSource("data:image/png;base64,AA")).toEqual({
      direct: "data:image/png;base64,AA",
    });
    expect(resolveImageSource("D:/a.png")).toEqual({ localPath: "D:/a.png" });
  });

  it("extracts markdown and html images in document order", () => {
    const content = [
      '<img alt="first" src="D:/1.png">',
      "![second](D:/2.png)",
      "![bad](javascript:x)",
      '<img src="data:image/png;base64,AA">',
    ].join("\n");
    const items = extractContentImages(content);
    expect(items.map((item) => item.path ?? item.src)).toEqual([
      "D:/1.png",
      "D:/2.png",
      "data:image/png;base64,AA",
    ]);
    expect(items[0].name).toBe("first");
    expect(items[1].name).toBe("second");
  });
});
