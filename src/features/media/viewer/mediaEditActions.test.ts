import { describe, expect, it, vi } from "vitest";
import { CommandError } from "../../../platform/invoke";
import { ERROR_CODE } from "../../../platform/errorCodes";
import {
  AnnotatorExportError,
  EXPORT_ERROR_IMAGE_LOAD_FAILED,
  EXPORT_ERROR_NO_CONTEXT,
} from "../image-editor/exportImage";
import {
  MediaComposerUnavailableError,
  canEditMediaItem,
  editFileName,
  mediaEditErrorMessage,
} from "./mediaEditActions";
import { pathItem, srcItem } from "./mediaSource";

vi.mock("../../../i18n", () => ({
  i18n: { t: (key: string) => (key === "imageEditor.fileNameSuffix" ? "-标注" : key) },
}));

describe("mediaEditActions", () => {
  it("只有图片能编辑", () => {
    expect(canEditMediaItem(pathItem("D:/a.png", "image"))).toBe(true);
    expect(canEditMediaItem(pathItem("D:/a.mp4", "video"))).toBe(false);
  });

  it("默认文件名为 原名-标注.png，没有原名时用 image", () => {
    expect(editFileName(pathItem("D:/x/photo.jpeg", "image"))).toBe("photo-标注.png");
    expect(editFileName(srcItem("data:image/png;base64,AA", ""))).toBe("image-标注.png");
  });

  it("导出错误按原因码映射文案", () => {
    expect(mediaEditErrorMessage(new AnnotatorExportError(EXPORT_ERROR_NO_CONTEXT))).toBe(
      `imageEditor.error.${EXPORT_ERROR_NO_CONTEXT}`,
    );
    expect(mediaEditErrorMessage(new AnnotatorExportError(EXPORT_ERROR_IMAGE_LOAD_FAILED))).toBe(
      `imageEditor.error.${EXPORT_ERROR_IMAGE_LOAD_FAILED}`,
    );
    expect(mediaEditErrorMessage(new AnnotatorExportError("OTHER"))).toBeUndefined();
  });

  it("宿主错误码按 mediaViewer.error.* 映射，未知码只显示标题", () => {
    const denied = new CommandError({
      code: ERROR_CODE.MEDIA_SAVE_DEST_DENIED,
      message: "x",
      retryable: false,
    });
    expect(mediaEditErrorMessage(denied)).toBe(
      `mediaViewer.error.${ERROR_CODE.MEDIA_SAVE_DEST_DENIED}`,
    );
    const unknown = new CommandError({ code: "SOMETHING", message: "x", retryable: false });
    expect(mediaEditErrorMessage(unknown)).toBeUndefined();
    expect(mediaEditErrorMessage(new Error("x"))).toBeUndefined();
  });

  it("没有输入框时给专门文案", () => {
    expect(mediaEditErrorMessage(new MediaComposerUnavailableError())).toBe(
      "imageEditor.error.noComposer",
    );
  });
});
