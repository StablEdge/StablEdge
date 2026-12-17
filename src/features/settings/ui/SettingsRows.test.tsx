import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SettingsActionButton } from "./SettingsRows";
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
} from "./settingsStyles";

/**
 * 操作按钮的宽度口径。
 *
 * 回归背景：默认样式带 `w-full`（沿用字段型控件，供 `SettingsControlSlot` 那种固定
 * 宽度槽位使用）。有人把它直接放进"说明文字 + 按钮"的自定义 flex 行后，`w-full` 把
 * flex 基准尺寸算成整行宽度，同行文字被压到 0 宽、逐字换行，看起来像竖排文本。
 */
describe("SettingsActionButton 宽度口径", () => {
  it("槽位内变体撑满槽位", () => {
    expect(SETTINGS_ACTION_BUTTON_CLASS).toContain("w-full");
  });

  it("行内变体不带 w-full 且不参与收缩", () => {
    expect(SETTINGS_INLINE_ACTION_BUTTON_CLASS).not.toContain("w-full");
    expect(SETTINGS_INLINE_ACTION_BUTTON_CLASS).toContain("shrink-0");
  });

  it("inline 按钮不会把 w-full 渲染到 DOM 上", () => {
    render(<SettingsActionButton inline>加目录</SettingsActionButton>);

    expect(screen.getByRole("button", { name: "加目录" }).className).not.toContain("w-full");
  });

  it("默认按钮仍撑满外层槽位", () => {
    render(<SettingsActionButton>换路径</SettingsActionButton>);

    expect(screen.getByRole("button", { name: "换路径" }).className).toContain("w-full");
  });
});
