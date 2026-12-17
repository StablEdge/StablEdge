// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installAppClipboardMirror,
  readClipboardAsPasteEvent,
  resetAppClipboardMirrorForTest,
} from "./menuPaste";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const CODE_REF_MIME = "application/x-stabledge-code-ref";

/** jsdom 没有 DataTransfer；按 Chromium 行为补一个最小实现：加了文件就多出 `Files` 类型。 */
class FakeDataTransfer {
  private readonly data = new Map<string, string>();
  private readonly files: File[] = [];
  readonly items = {
    add: (file: File) => {
      this.files.push(file);
    },
    [Symbol.iterator]: () =>
      this.files
        .map((file) => ({ kind: "file", type: file.type, getAsFile: () => file }))
        [Symbol.iterator](),
  };
  get types(): string[] {
    return [...this.data.keys(), ...(this.files.length > 0 ? ["Files"] : [])];
  }
  setData(type: string, value: string) {
    this.data.set(type, value);
  }
  getData(type: string) {
    return this.data.get(type) ?? "";
  }
  get fileList() {
    return this.files;
  }
}

function stubClipboard(text: string, images: Array<{ type: string }> = []) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      readText: vi.fn(async () => text),
      read: vi.fn(async () => [
        {
          types: images.map((image) => image.type),
          getType: async (type: string) => new Blob(["x"], { type }),
        },
      ]),
    },
  });
}

/** 模拟应用内某处 copy 处理写了自定义格式，事件冒泡到 window。 */
function dispatchAppCopy(plain: string, custom: Record<string, string>) {
  const data = new FakeDataTransfer();
  data.setData("text/plain", plain);
  for (const [type, value] of Object.entries(custom)) data.setData(type, value);
  const event = new Event("copy");
  Object.defineProperty(event, "clipboardData", { value: data });
  window.dispatchEvent(event);
}

beforeEach(() => {
  vi.stubGlobal("DataTransfer", FakeDataTransfer);
  invokeCmd.mockResolvedValue([]);
  installAppClipboardMirror();
});

afterEach(() => {
  resetAppClipboardMirrorForTest();
  vi.unstubAllGlobals();
  invokeCmd.mockReset();
});

async function read() {
  return (await readClipboardAsPasteEvent()).clipboardData as unknown as FakeDataTransfer;
}

describe("右键粘贴拼出与 Ctrl+V 等价的粘贴事件", () => {
  it("纯文本照常带上", async () => {
    stubClipboard("hello");
    const data = await read();
    expect(data.getData("text/plain")).toBe("hello");
    expect(data.types).not.toContain("Files");
  });

  it("剪贴板里的截图作为图片文件带上", async () => {
    stubClipboard("", [{ type: "image/png" }]);
    const data = await read();
    expect(data.types).toContain("Files");
    expect(data.fileList[0]).toMatchObject({ type: "image/png", name: "pasted-image.png" });
  });

  it("jpeg 截图按 jpg 扩展名命名", async () => {
    stubClipboard("", [{ type: "image/jpeg" }]);
    expect((await read()).fileList[0]).toMatchObject({ name: "pasted-image.jpg" });
  });

  it("剪贴板里的 SVG 不当图片带上（不会变成 pasted-image.svg+xml）", async () => {
    stubClipboard("<svg/>", [{ type: "image/svg+xml" }]);
    const data = await read();
    expect(data.fileList).toHaveLength(0);
    expect(data.getData("text/plain")).toBe("<svg/>");
  });

  it("资源管理器复制的文件：放占位文件，让粘贴处理按 Host 路径落成附件", async () => {
    stubClipboard("C:\\docs\\a.txt");
    invokeCmd.mockResolvedValue(["C:\\docs\\a.txt"]);
    const data = await read();
    expect(data.types).toContain("Files");
    expect(data.fileList).toHaveLength(1);
  });

  it("应用内复制的自定义格式在纯文本未变时还原", async () => {
    dispatchAppCopy("src/a.ts:1-3", { [CODE_REF_MIME]: '{"path":"src/a.ts"}' });
    stubClipboard("src/a.ts:1-3");
    expect((await read()).getData(CODE_REF_MIME)).toBe('{"path":"src/a.ts"}');
  });

  it("之后在别处复制过（纯文本变了）就不再还原", async () => {
    dispatchAppCopy("src/a.ts:1-3", { [CODE_REF_MIME]: '{"path":"src/a.ts"}' });
    stubClipboard("别的内容");
    expect((await read()).getData(CODE_REF_MIME)).toBe("");
  });

  it("读剪贴板失败时退化为空事件而不抛错", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn(async () => Promise.reject(new Error("denied"))),
        read: vi.fn(async () => Promise.reject(new Error("denied"))),
      },
    });
    invokeCmd.mockRejectedValue(new Error("no host"));
    const data = await read();
    expect(data.types).toEqual([]);
  });
});
