// @vitest-environment jsdom
// Linux 窗口自绘圆角：该不该挂的纯判定，和挂 / 撤属性本身。
// 装上之后跟着窗口状态变化见 windowCorners.install.test.ts，样式规则见 windowCorners.css.test.ts。
import { describe, expect, it } from "vitest";
import { APP_FORM_ISLAND, WINDOW_CORNERS_ATTR, WINDOW_CORNERS_ROUNDED } from "./constants";
import {
  applyWindowCorners,
  isRoundedCornerWindowLabel,
  shouldRoundWindowCorners,
  type WindowCornersState,
} from "./windowCorners";

const ROUNDED_STATE: WindowCornersState = {
  linuxHost: true,
  windowLabel: "main",
  pluginWindowShell: false,
  appForm: null,
  expanded: false,
};

describe("shouldRoundWindowCorners", () => {
  it("Linux 主窗口 / 工作区窗口、非岛、未展开时挂圆角", () => {
    expect(shouldRoundWindowCorners(ROUNDED_STATE)).toBe(true);
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, windowLabel: "workspace-3" })).toBe(true);
  });

  it("非 Linux 宿主一律不挂（Windows / macOS 的圆角归系统）", () => {
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, linuxHost: false })).toBe(false);
  });

  it("插件窗口与其它窗口一律不挂", () => {
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, windowLabel: "plugin-window-a" })).toBe(
      false,
    );
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, pluginWindowShell: true })).toBe(false);
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, windowLabel: "colleague-im" })).toBe(false);
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, windowLabel: "browser-tab-1" })).toBe(
      false,
    );
  });

  it("岛形态与最大化 / 全屏时不挂", () => {
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, appForm: APP_FORM_ISLAND })).toBe(false);
    expect(shouldRoundWindowCorners({ ...ROUNDED_STATE, expanded: true })).toBe(false);
  });

  it("只认主窗口与工作区窗口 label", () => {
    expect(isRoundedCornerWindowLabel("main")).toBe(true);
    expect(isRoundedCornerWindowLabel("workspace-abc")).toBe(true);
    expect(isRoundedCornerWindowLabel("plugin-window-abc")).toBe(false);
    expect(isRoundedCornerWindowLabel("plugin-web-abc")).toBe(false);
    expect(isRoundedCornerWindowLabel("mainx")).toBe(false);
  });
});

describe("applyWindowCorners", () => {
  it("开启挂属性、关闭撤属性，重复调用不出错", () => {
    const root = document.createElement("html");
    applyWindowCorners(true, root);
    applyWindowCorners(true, root);
    expect(root.getAttribute(WINDOW_CORNERS_ATTR)).toBe(WINDOW_CORNERS_ROUNDED);
    applyWindowCorners(false, root);
    applyWindowCorners(false, root);
    expect(root.hasAttribute(WINDOW_CORNERS_ATTR)).toBe(false);
  });
});
