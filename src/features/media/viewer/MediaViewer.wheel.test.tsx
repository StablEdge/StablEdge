/**
 * 需求变更（用户 11-17 11:45）：对话里点开的图片查看器，图片上直接滚轮就缩放，
 * 滚轮不冒泡到外层（对话区、页面都不跟着滚），也不触发应用整体缩放。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useAppZoomShortcuts } from "../../../components/Layout/useAppZoomShortcuts";
import { DEFAULT_FONT_SIZE, useThemeStore } from "../../../stores/themeStore";
import { MediaViewer } from "./MediaViewer";
import { srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));

const A = srcItem("data:image/png;base64,AAAA", "a.png");

function openViewer() {
  render(<MediaViewer />);
  act(() => useMediaViewerStore.getState().show([A], 0, "thread-1"));
}

beforeEach(() => {
  act(() => useMediaViewerStore.getState().close());
  useThemeStore.getState().setFontSize(DEFAULT_FONT_SIZE);
});

describe("MediaViewer 滚轮缩放", () => {
  it("图片上普通滚轮直接缩放，事件不冒泡到 document", () => {
    openViewer();
    const outer = vi.fn();
    document.addEventListener("wheel", outer);
    const image = screen.getByTestId("media-viewer-image");

    const notCancelled = fireEvent.wheel(image, { deltaY: -100, clientX: 30, clientY: 30 });

    expect(notCancelled).toBe(false);
    expect(image).toHaveAttribute("aria-label", "a.png · 111% · 0°");
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener("wheel", outer);
  });

  it("Ctrl + 滚轮只缩放图片，界面字号不变", () => {
    renderHook(() => useAppZoomShortcuts());
    openViewer();
    const image = screen.getByTestId("media-viewer-image");
    fireEvent.wheel(image, { deltaY: -100, ctrlKey: true });
    expect(image).toHaveAttribute("aria-label", "a.png · 111% · 0°");
    expect(useThemeStore.getState().fontSize).toBe(DEFAULT_FONT_SIZE);
  });
});
