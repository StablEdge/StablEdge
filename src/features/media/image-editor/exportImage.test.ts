import { describe, expect, it, vi } from "vitest";
import { EXPORT_MIME_TYPE } from "./annotatorConstants";
import {
  AnnotatorExportError,
  EXPORT_ERROR_ENCODE_FAILED,
  EXPORT_ERROR_NO_CONTEXT,
  annotatedFileName,
  exportAnnotatedImage,
} from "./exportImage";
import type { Shape } from "./shapes";

interface MockCanvas {
  width: number;
  height: number;
  getContext: ReturnType<typeof vi.fn>;
  toBlob: ReturnType<typeof vi.fn>;
}

function mockContext() {
  return {
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    ellipse: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
  };
}

function mockCanvas(ctx: ReturnType<typeof mockContext> | null, blob: Blob | null): MockCanvas {
  return {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(blob)),
  };
}

const image = {} as CanvasImageSource;
const naturalSize = { width: 1920, height: 1080 };
const shapes: Shape[] = [
  { id: "r", type: "rect", x: 1, y: 2, w: 3, h: 4, stroke: "#f00", width: 2 },
];

describe("exportAnnotatedImage", () => {
  it("按原图尺寸建离屏画布，叠底图和标注，编码为 PNG", async () => {
    const ctx = mockContext();
    const blob = new Blob(["x"], { type: EXPORT_MIME_TYPE });
    const canvas = mockCanvas(ctx, blob);
    const result = await exportAnnotatedImage({
      image,
      naturalSize,
      shapes,
      createCanvas: () => canvas as unknown as HTMLCanvasElement,
    });
    expect(result).toBe(blob);
    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(1080);
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 1920, 1080);
    expect(ctx.rect).toHaveBeenCalledWith(1, 2, 3, 4);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), EXPORT_MIME_TYPE);
  });

  it("拿不到 2D 上下文时以错误码拒绝", async () => {
    const canvas = mockCanvas(null, null);
    await expect(
      exportAnnotatedImage({
        image,
        naturalSize,
        shapes,
        createCanvas: () => canvas as unknown as HTMLCanvasElement,
      }),
    ).rejects.toMatchObject({ code: EXPORT_ERROR_NO_CONTEXT });
  });

  it("编码失败时以错误码拒绝", async () => {
    const canvas = mockCanvas(mockContext(), null);
    const promise = exportAnnotatedImage({
      image,
      naturalSize,
      shapes,
      createCanvas: () => canvas as unknown as HTMLCanvasElement,
    });
    await expect(promise).rejects.toBeInstanceOf(AnnotatorExportError);
    await expect(promise).rejects.toMatchObject({ code: EXPORT_ERROR_ENCODE_FAILED });
  });
});

describe("annotatedFileName", () => {
  it("去掉原扩展名后加后缀，统一为 .png", () => {
    expect(annotatedFileName("screenshot.jpg", "-标注")).toBe("screenshot-标注.png");
    expect(annotatedFileName("a.b.webp", "-x")).toBe("a.b-x.png");
    expect(annotatedFileName("noext", "-x")).toBe("noext-x.png");
    expect(annotatedFileName(".hidden", "-x")).toBe(".hidden-x.png");
  });
});
