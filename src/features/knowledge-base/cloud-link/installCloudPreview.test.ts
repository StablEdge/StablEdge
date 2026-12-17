import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const modal = vi.hoisted(() => ({ CloudFilePreviewModal: () => null }));
const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("../../../components/KnowledgeBase/CloudFilePreviewModal", () => modal);
vi.mock("../../../platform/log", () => ({ logger: log }));

import type { CloudFilePreviewModal as RealModal } from "../../../components/KnowledgeBase/CloudFilePreviewModal";
import {
  canOpenCloudPreview,
  cloudPreviewModal,
  registerCloudPreviewModal,
  type CloudPreviewModalComponent,
} from "./cloudPreviewModalSlot";
import { installCloudFilePreview } from "./installCloudPreview";

const SRC = fileURLToPath(new URL("../../../", import.meta.url));
// *.perf.tsx 是只由 perf 配置跑的测量文件（如 themedIcon.perf.tsx），和测试一样不算应用入口。
const TEST_FILE = /\.(?:test|perf)\.tsx?$/;
const ROOT_CALL = /\b(?:createRoot|hydrateRoot)\(/;

/** src 下（不含测试）所有挂 React 根的入口文件，相对 src、用 / 分隔。 */
function reactRootEntries(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : reactRootEntries(path);
    if (!/\.tsx?$/.test(entry.name) || TEST_FILE.test(entry.name)) return [];
    return ROOT_CALL.test(readFileSync(path, "utf-8"))
      ? [relative(SRC, path).replace(/\\/g, "/")]
      : [];
  });
}

beforeEach(() => {
  log.warn.mockClear();
  registerCloudPreviewModal(null);
});

/**
 * 云盘链接的预览弹窗改由登记槽注入，断开 markdownConfig → CloudLink → CloudFilePreviewModal →
 * EditorBody → MarkdownPreview → markdownConfig 的循环；行为靠入口启动时登记保持不变。
 */
describe("云盘预览弹窗登记", () => {
  it("知识库的预览弹窗能直接登记进槽", () => {
    expectTypeOf<typeof RealModal>().toExtend<CloudPreviewModalComponent>();
  });

  it("注入后：槽里就是知识库的预览弹窗，重复安装结果不变", () => {
    installCloudFilePreview();
    expect(cloudPreviewModal()).toBe(modal.CloudFilePreviewModal);
    installCloudFilePreview();
    expect(cloudPreviewModal()).toBe(modal.CloudFilePreviewModal);
    expect(canOpenCloudPreview()).toBe(true);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("未注入：不抛错、不弹窗，只记一次 warn；重新登记后再缺又会记", () => {
    expect(cloudPreviewModal()).toBeNull();
    expect(canOpenCloudPreview()).toBe(false);
    expect(canOpenCloudPreview()).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    installCloudFilePreview();
    registerCloudPreviewModal(null);
    expect(canOpenCloudPreview()).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it("所有挂 React 根的入口都在挂载前安装（目前只有 main.tsx）", () => {
    const entries = reactRootEntries();
    expect(entries).toEqual(["main.tsx"]);
    for (const entry of entries) {
      const text = readFileSync(join(SRC, entry), "utf-8");
      // 截图框选窗之外才装（main.tsx 里包在 isScreenshotOverlayWindow 判断内），允许缩进。
      const install = text.search(/\n[ \t]*installCloudFilePreview\(\);/);
      expect(install, entry).toBeGreaterThan(-1);
      expect(install, entry).toBeLessThan(text.search(ROOT_CALL));
    }
  });
});
