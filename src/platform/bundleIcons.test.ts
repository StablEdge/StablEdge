import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// 应用图标是按尺寸逐张手调的像素画（8×8 燕子），不能用一张大图缩放出来；这里锁住
// 帧清单和每张 PNG 的实际像素，防止有人用 `tauri icon` 之类的工具重新生成或漏帧。

const TAURI_DIR = path.join(process.cwd(), "src-tauri");
const ICONS_DIR = path.join(TAURI_DIR, "icons");

/** icon.ico 必须包含的帧边长（与素材 logo-design/final/desktop-icons/blue/icon.ico 一致）。 */
const ICO_FRAME_SIZES = [16, 24, 32, 48, 64, 256] as const;

/** icon.png 的边长，以素材实际为准。 */
const ICON_PNG_SIZE = 512;

/** 文件名 → 实际像素边长（正方形）。 */
const PNG_SIZES: Readonly<Record<string, number>> = {
  "32x32.png": 32,
  "64x64.png": 64,
  "128x128.png": 128,
  "128x128@2x.png": 256,
  "icon.png": ICON_PNG_SIZE,
  "Square30x30Logo.png": 30,
  "Square44x44Logo.png": 44,
  "Square71x71Logo.png": 71,
  "Square89x89Logo.png": 89,
  "Square107x107Logo.png": 107,
  "Square142x142Logo.png": 142,
  "Square150x150Logo.png": 150,
  "Square284x284Logo.png": 284,
  "Square310x310Logo.png": 310,
};

/** ICO 文件头：reserved(2) + type(2) + count(2)。 */
const ICO_HEADER_BYTES = 6;
const ICO_COUNT_OFFSET = 4;
/** ICO 目录项：每帧 16 字节，第 0 字节是宽、第 1 字节是高。 */
const ICO_ENTRY_BYTES = 16;
const ICO_ENTRY_HEIGHT_OFFSET = 1;
/** 目录项里宽高只有一个字节，0 表示 256。 */
const ICO_ZERO_MEANS = 256;

/** PNG 签名 8 字节 + IHDR 块长度 4 字节 + 块类型 4 字节，之后是宽、高（大端 uint32）。 */
const PNG_IHDR_TYPE_OFFSET = 12;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;

function readIcoFrames(file: string): Array<{ width: number; height: number }> {
  const buf = readFileSync(file);
  const count = buf.readUInt16LE(ICO_COUNT_OFFSET);
  return Array.from({ length: count }, (_, i) => {
    const entry = ICO_HEADER_BYTES + i * ICO_ENTRY_BYTES;
    return {
      width: buf[entry] || ICO_ZERO_MEANS,
      height: buf[entry + ICO_ENTRY_HEIGHT_OFFSET] || ICO_ZERO_MEANS,
    };
  });
}

function readPngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.toString("ascii", PNG_IHDR_TYPE_OFFSET, PNG_WIDTH_OFFSET)).toBe("IHDR");
  return { width: buf.readUInt32BE(PNG_WIDTH_OFFSET), height: buf.readUInt32BE(PNG_HEIGHT_OFFSET) };
}

describe("应用图标尺寸", () => {
  it("icon.ico 的帧清单与素材一致，且都是正方形", () => {
    const frames = readIcoFrames(path.join(ICONS_DIR, "icon.ico"));
    for (const frame of frames) expect(frame.height).toBe(frame.width);
    const sizes = frames.map((frame) => frame.width).sort((a, b) => a - b);
    expect(sizes).toEqual([...ICO_FRAME_SIZES]);
  });

  it("tauri.conf.json 的 bundle.icon 列出的文件都存在", () => {
    const conf = JSON.parse(readFileSync(path.join(TAURI_DIR, "tauri.conf.json"), "utf8")) as {
      bundle?: { icon?: string[] };
    };
    const icons = conf.bundle?.icon ?? [];
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(existsSync(path.join(TAURI_DIR, icon)), icon).toBe(true);
  });

  it.each(Object.entries(PNG_SIZES))("%s 的实际像素是 %i", (name, size) => {
    expect(readPngSize(path.join(ICONS_DIR, name))).toEqual({ width: size, height: size });
  });
});
