// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { STORAGE_KEY } from "../../platform/storage";
import { XLSX_CANVAS_DEFAULT_ON } from "./constants";

// 开关的存取只在还允许回旧编辑器时生效；这一组测留在树里的旧逻辑（0.4.7 删旧编辑器时一起处理）。
// 常量为 false 的行为由下面 legacyEditor.enabled = false 的用例覆盖。
const legacyEditor = vi.hoisted(() => ({ enabled: true }));
vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  get XLSX_LEGACY_EDITOR_ENABLED() {
    return legacyEditor.enabled;
  },
}));
import { isXlsxPathBacked } from "./xlsxPathBacked";
import {
  isXlsxCanvasEnabled,
  setXlsxCanvasEnabled,
  showXlsxCanvasDevToggle,
  subscribeXlsxCanvas,
} from "./xlsxCanvasDevSwitch";

const PATH = "D:\\a\\b.xlsx";

describe("xlsxCanvasDevSwitch（正式开关）", () => {
  afterEach(() => localStorage.removeItem(STORAGE_KEY.XLSX_CANVAS));

  it("本机没存过：按默认值，按路径加载也跟着默认值", () => {
    expect(isXlsxCanvasEnabled()).toBe(XLSX_CANVAS_DEFAULT_ON);
    expect(isXlsxPathBacked(PATH)).toBe(XLSX_CANVAS_DEFAULT_ON);
  });

  it("切到非默认值写键并通知订阅方，切回默认值清键；取消订阅后不再通知", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeXlsxCanvas(listener);
    const flipped = !XLSX_CANVAS_DEFAULT_ON;

    setXlsxCanvasEnabled(flipped);
    expect(localStorage.getItem(STORAGE_KEY.XLSX_CANVAS)).toBe(flipped ? "1" : "0");
    expect(isXlsxCanvasEnabled()).toBe(flipped);
    expect(isXlsxPathBacked(PATH)).toBe(flipped);

    setXlsxCanvasEnabled(XLSX_CANVAS_DEFAULT_ON);
    expect(localStorage.getItem(STORAGE_KEY.XLSX_CANVAS)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setXlsxCanvasEnabled(flipped);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("本机存的开 / 关优先于默认值（可回退），认不出的值按默认", () => {
    localStorage.setItem(STORAGE_KEY.XLSX_CANVAS, "1");
    expect(isXlsxCanvasEnabled()).toBe(true);
    localStorage.setItem(STORAGE_KEY.XLSX_CANVAS, "0");
    expect(isXlsxCanvasEnabled()).toBe(false);
    localStorage.setItem(STORAGE_KEY.XLSX_CANVAS, "yes");
    expect(isXlsxCanvasEnabled()).toBe(XLSX_CANVAS_DEFAULT_ON);
  });

  it("单测里不显示调试按钮，渲染出的 DOM 与正式包一致", () => {
    expect(showXlsxCanvasDevToggle()).toBe(false);
  });
});

describe("xlsxCanvasDevSwitch（不允许回旧编辑器）", () => {
  afterEach(() => {
    legacyEditor.enabled = true;
    localStorage.removeItem(STORAGE_KEY.XLSX_CANVAS);
  });

  it("常量为 false：调试按钮不出现，本机存的「关」被忽略，一律走 Canvas", () => {
    legacyEditor.enabled = false;
    localStorage.setItem(STORAGE_KEY.XLSX_CANVAS, "0");
    expect(showXlsxCanvasDevToggle()).toBe(false);
    expect(isXlsxCanvasEnabled()).toBe(true);
    expect(isXlsxPathBacked(PATH)).toBe(true);
  });
});
