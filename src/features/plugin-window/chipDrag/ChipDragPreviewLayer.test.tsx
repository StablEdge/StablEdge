import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginChatChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import { ChipDragPreviewLayer } from "./ChipDragPreviewLayer";
import { chipDragPreview } from "./chipDragPreviewStore";
import { CHIP_DRAG_I18N_KEY, CHIP_DRAG_PREVIEW_OFFSET_PX } from "./constants";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const DECL: PluginChatChipDecl = {
  pluginId: "com.example.notes",
  pluginName: "Notes",
  verified: true,
  chipId: "note",
  title: "Note",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
};

const SELECTOR = "[data-plugin-chip-drag-preview]";
/** 透明硬规则：外层不得铺底色 / 背景图 / 阴影，也不得接收指针。 */
const FORBIDDEN_LAYER_CLASS = /(^|\s)(bg-|shadow|backdrop-)/;

afterEach(() => {
  act(() => chipDragPreview.hide());
});

describe("ChipDragPreviewLayer", () => {
  it("renders nothing while idle or while the cursor is outside this window", () => {
    const { container } = render(<ChipDragPreviewLayer />);
    expect(container.querySelector(SELECTOR)).toBeNull();
    act(() => chipDragPreview.show(DECL));
    // 还没读到光标（或光标在主窗口上，交主窗口画）。
    expect(container.querySelector(SELECTOR)).toBeNull();
  });

  it("follows the host cursor inside the window and keeps the transparent window rule", () => {
    const { container } = render(<ChipDragPreviewLayer />);
    act(() => {
      chipDragPreview.show(DECL);
      chipDragPreview.moveTo({ x: 40, y: 50 });
    });
    const layer = container.querySelector<HTMLElement>(SELECTOR);
    expect(layer).not.toBeNull();
    expect(layer?.className).toContain("pointer-events-none");
    expect(layer?.className).not.toMatch(FORBIDDEN_LAYER_CLASS);
    expect(layer?.style.background).toBe("");
    expect(layer?.style.transform).toBe(
      `translate(${40 + CHIP_DRAG_PREVIEW_OFFSET_PX}px, ${50 + CHIP_DRAG_PREVIEW_OFFSET_PX}px)`,
    );
    expect(layer?.textContent).toContain("Note");
    expect(layer?.textContent).toContain(CHIP_DRAG_I18N_KEY.HINT);

    act(() => chipDragPreview.moveTo(null));
    expect(container.querySelector(SELECTOR)).toBeNull();
  });

  it("disappears when the drag ends", () => {
    const { container } = render(<ChipDragPreviewLayer />);
    act(() => {
      chipDragPreview.show(DECL);
      chipDragPreview.moveTo({ x: 1, y: 1 });
    });
    act(() => chipDragPreview.hide());
    expect(container.querySelector(SELECTOR)).toBeNull();
    // 结束后再报坐标不会把预览画回来。
    act(() => chipDragPreview.moveTo({ x: 2, y: 2 }));
    expect(container.querySelector(SELECTOR)).toBeNull();
  });
});
