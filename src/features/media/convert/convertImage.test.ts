import { beforeEach, describe, expect, it, vi } from "vitest";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import { useSystemReminderStore } from "../../system-reminders";
import { pathItem } from "../viewer/mediaSource";
import type { MediaItem } from "../viewer/mediaViewerTypes";
import {
  convertFormatsFor,
  convertMediaImage,
  convertedFileName,
  currentImageFormat,
} from "./convertImage";

const host = vi.hoisted(() => ({
  invoke: vi.fn(),
  pickSave: vi.fn(),
  rasterize: vi.fn(),
}));

vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: host.invoke,
}));
vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath: host.pickSave }));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("./rasterize", () => ({ rasterizeImage: host.rasterize }));

const JPEG_DATA_URL = "data:image/jpeg;base64,QUJD";
const PNG_DATA_URL = "data:image/png;base64,REVG";

function localImage(path: string): MediaItem {
  return { ...pathItem(path, "image"), src: "data:image/webp;base64,AA" };
}

function denied(code: string): CommandError {
  return new CommandError({ code, message: "denied", retryable: false });
}

beforeEach(() => {
  host.invoke.mockReset();
  host.pickSave.mockReset();
  host.rasterize.mockReset();
  host.rasterize.mockImplementation((_src: string, options: { mime: string }) =>
    Promise.resolve(options.mime === "image/jpeg" ? JPEG_DATA_URL : PNG_DATA_URL),
  );
  useSystemReminderStore.getState().reset();
});

describe("currentImageFormat / convertFormatsFor", () => {
  it("offers only the other format for PNG and JPG files", () => {
    expect(convertFormatsFor(pathItem("D:/a/shot.PNG", "image"))).toEqual(["jpg"]);
    expect(convertFormatsFor(pathItem("D:/a/photo.jpeg", "image"))).toEqual(["png"]);
    expect(convertFormatsFor(pathItem("D:/a/photo.jpg", "image"))).toEqual(["png"]);
  });

  it("offers both for SVG, WebP and other images", () => {
    expect(convertFormatsFor(pathItem("D:/a/logo.svg", "image"))).toEqual(["png", "jpg"]);
    expect(convertFormatsFor(pathItem("D:/a/pic.webp", "image"))).toEqual(["png", "jpg"]);
  });

  it("reads the format of inline images from the data URL", () => {
    const inline = { kind: "image" as const, name: "image", src: "data:image/png;base64,AA" };
    expect(currentImageFormat(inline)).toBe("png");
    expect(convertFormatsFor(inline)).toEqual(["jpg"]);
  });

  it("offers nothing for videos", () => {
    expect(convertFormatsFor(pathItem("D:/v/clip.mp4", "video"))).toEqual([]);
  });
});

describe("convertedFileName", () => {
  it("swaps the extension for the target format", () => {
    expect(convertedFileName("logo.svg", "png")).toBe("logo.png");
    expect(convertedFileName("photo.webp", "jpg")).toBe("photo.jpg");
  });

  it("falls back to a timestamped name", () => {
    expect(convertedFileName("", "jpg", 9)).toBe("image-9.jpg");
  });

  it("replaces characters Windows does not allow in file names", () => {
    expect(convertedFileName('a:b*c?"d<e>|f.svg', "png")).toBe("a_b_c__d_e__f.png");
    expect(convertedFileName("?.png", "jpg", 9)).toBe("_.jpg");
    expect(convertedFileName("...", "jpg", 9)).toBe("image-9.jpg");
  });
});

describe("convertMediaImage", () => {
  it("writes beside the source through media_write_image without a dialog", async () => {
    host.invoke.mockResolvedValue("D:\\pics\\pic.jpg");
    await expect(convertMediaImage(localImage("D:/pics/pic.webp"), "jpg")).resolves.toBe(
      "D:\\pics\\pic.jpg",
    );
    expect(host.invoke).toHaveBeenCalledWith("media_write_image", {
      base64Png: "QUJD",
      srcPath: "D:/pics/pic.webp",
      destPath: null,
      threadId: null,
      fileName: "pic.jpg",
      scopeToken: "scope-1",
    });
    expect(host.pickSave).not.toHaveBeenCalled();
    const reminders = useSystemReminderStore.getState().reminders;
    expect(reminders[0]).toMatchObject({ tone: "info", message: "D:\\pics\\pic.jpg" });
  });

  // 对话里的图片 name 是 Markdown alt（svg1117），文件名要取路径里的 svg-1117。
  it("names the output after the file on disk, not the markdown alt text", async () => {
    host.invoke.mockResolvedValue("D:\\pics\\svg-1117.jpg");
    const item = { ...pathItem("D:/pics/svg-1117.svg", "image", "svg1117"), src: PNG_DATA_URL };
    await convertMediaImage(item, "jpg");
    expect(host.invoke).toHaveBeenCalledWith(
      "media_write_image",
      expect.objectContaining({ srcPath: "D:/pics/svg-1117.svg", fileName: "svg-1117.jpg" }),
    );
  });

  it("paints JPG on a white background and keeps PNG transparent", async () => {
    host.invoke.mockResolvedValue("D:\\pics\\out");
    await convertMediaImage(localImage("D:/pics/pic.webp"), "jpg");
    expect(host.rasterize).toHaveBeenLastCalledWith(
      "data:image/webp;base64,AA",
      expect.objectContaining({ mime: "image/jpeg", background: "#ffffff" }),
    );
    await convertMediaImage(localImage("D:/pics/pic.webp"), "png");
    expect(host.rasterize).toHaveBeenLastCalledWith(
      "data:image/webp;base64,AA",
      expect.objectContaining({ mime: "image/png", background: undefined }),
    );
  });

  it.each([ERROR_CODE.MEDIA_SAVE_DEST_DENIED, ERROR_CODE.MEDIA_SAVE_SOURCE_DENIED])(
    "falls back to the save dialog when the source folder is refused (%s)",
    async (code) => {
      host.invoke.mockRejectedValueOnce(denied(code)).mockResolvedValueOnce("E:\\out\\pic.png");
      host.pickSave.mockResolvedValue("E:\\out\\pic.png");
      await expect(convertMediaImage(localImage("C:/app/pic.webp"), "png")).resolves.toBe(
        "E:\\out\\pic.png",
      );
      expect(host.invoke).toHaveBeenLastCalledWith(
        "media_write_image",
        expect.objectContaining({ srcPath: "C:/app/pic.webp", destPath: "E:\\out\\pic.png" }),
      );
    },
  );

  it("asks for a location for inline images and stops when cancelled", async () => {
    host.pickSave.mockResolvedValue(null);
    const inline: MediaItem = {
      kind: "image",
      name: "chart.png",
      src: PNG_DATA_URL,
      sourceKey: "src:x",
    };
    await expect(convertMediaImage(inline, "jpg")).resolves.toBeNull();
    expect(host.pickSave).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "chart.jpg" }),
    );
    expect(host.invoke).not.toHaveBeenCalled();
    expect(useSystemReminderStore.getState().reminders).toHaveLength(0);
  });

  it("reports other failures without falling back", async () => {
    host.invoke.mockRejectedValue(denied(ERROR_CODE.MEDIA_WRITE_TOO_LARGE));
    await expect(convertMediaImage(localImage("D:/pics/pic.webp"), "png")).resolves.toBeNull();
    expect(host.pickSave).not.toHaveBeenCalled();
    const reminders = useSystemReminderStore.getState().reminders;
    expect(reminders[0]).toMatchObject({
      tone: "warning",
      title: "mediaViewer.convertFailed",
      message: "mediaViewer.error.MEDIA_WRITE_TOO_LARGE",
    });
  });
});
