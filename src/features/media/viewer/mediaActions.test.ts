import { afterEach, describe, expect, it, vi } from "vitest";
import { copyMediaImage, pngFileName } from "./mediaActions";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));
const invoke = vi.hoisted(() => ({ fn: vi.fn((..._args: unknown[]) => Promise.resolve()) }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invokeCmd: (...args: unknown[]) => invoke.fn(...args),
}));

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

describe("copyMediaImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubClipboard() {
    const write = vi.fn((_items: unknown[]) => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly items: Record<string, unknown>) {}
      },
    );
    return write;
  }

  it("macOS: hands the PNG to the host pasteboard, never the web clipboard (\u00a761)", async () => {
    os.mac = true;
    invoke.fn.mockClear();
    const write = stubClipboard();
    await expect(
      copyMediaImage({ kind: "image", name: "a.png", src: PNG_DATA_URL } as never),
    ).resolves.toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(invoke.fn).toHaveBeenCalledWith("clipboard_write_image", { base64Png: "iVBORw0KGgo=" });
  });

  it("macOS: reports failure when the host write fails", async () => {
    os.mac = true;
    invoke.fn.mockClear();
    invoke.fn.mockRejectedValueOnce(new Error("pasteboard"));
    stubClipboard();
    await expect(
      copyMediaImage({ kind: "image", name: "a.png", src: PNG_DATA_URL } as never),
    ).resolves.toBe(false);
  });

  it("other platforms keep loading the PNG before writing", async () => {
    os.mac = false;
    const write = stubClipboard();
    const pending = copyMediaImage({ kind: "image", name: "a.png", src: PNG_DATA_URL } as never);
    expect(write).not.toHaveBeenCalled();
    await expect(pending).resolves.toBe(true);
    const item = write.mock.calls[0]?.[0]?.[0] as { items: Record<string, unknown> };
    expect(item.items["image/png"]).toBeInstanceOf(Blob);
  });
});

describe("pngFileName", () => {
  it("swaps the extension for png", () => {
    expect(pngFileName("cat.jpg")).toBe("cat.png");
    expect(pngFileName("shot")).toBe("shot.png");
  });

  it("falls back to a timestamped name", () => {
    expect(pngFileName("", 5)).toBe("image-5.png");
    expect(pngFileName(".png", 7)).toBe("image-7.png");
  });
});
