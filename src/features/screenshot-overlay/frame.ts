/**
 * 冻结帧：宿主给的原始 RGBA 字节 → ImageData（物理像素 1:1），并画到底层画布。
 */

export class FrameDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameDecodeError";
  }
}

const RGBA_BYTES = 4;

/** 字节数必须正好是 width × height × 4；能直接借用底层缓冲时不复制。 */
export function frameToImageData(bytes: Uint8Array, width: number, height: number): ImageData {
  if (width <= 0 || height <= 0 || bytes.byteLength !== width * height * RGBA_BYTES) {
    throw new FrameDecodeError(`frame size mismatch: ${bytes.byteLength} for ${width}x${height}`);
  }
  const buffer = bytes.buffer;
  const pixels =
    buffer instanceof ArrayBuffer
      ? new Uint8ClampedArray(buffer, bytes.byteOffset, bytes.byteLength)
      : Uint8ClampedArray.from(bytes);
  return new ImageData(pixels, width, height);
}

/** 画布按物理像素建，再原样放上冻结帧。 */
export function paintFrame(canvas: HTMLCanvasElement, frame: ImageData): void {
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new FrameDecodeError("2d context unavailable");
  ctx.putImageData(frame, 0, 0);
}
