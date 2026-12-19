/**
 * ISSUE-0075：主界面 Ctrl+滚轮、Ctrl+= / - / 0 缩放复用「界面字号」档并持久化。
 */
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_ZOOM_ATTR, APP_ZOOM_OWNER } from "../../shared/appZoomOwner";
import { DEFAULT_FONT_SIZE, useThemeStore } from "../../stores/themeStore";
import {
  APP_ZOOM_MAX,
  APP_ZOOM_MIN,
  APP_ZOOM_WHEEL_PX,
  appZoomKeyAction,
  stepAppZoom,
  useAppZoomShortcuts,
} from "./useAppZoomShortcuts";

function press(
  key: string,
  init: KeyboardEventInit = { ctrlKey: true },
  target: EventTarget = window,
) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function wheel(
  deltaY: number,
  init: WheelEventInit = { ctrlKey: true },
  target: EventTarget = window,
) {
  const event = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const fontSize = () => useThemeStore.getState().fontSize;

beforeEach(() => {
  useThemeStore.getState().setFontSize(DEFAULT_FONT_SIZE);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("app zoom steps", () => {
  it("按档移动并夹在上下限内", () => {
    expect(stepAppZoom("md", 1)).toBe("lg");
    expect(stepAppZoom("md", -1)).toBe("base");
    expect(stepAppZoom(APP_ZOOM_MAX, 1)).toBe(APP_ZOOM_MAX);
    expect(stepAppZoom(APP_ZOOM_MIN, -1)).toBe(APP_ZOOM_MIN);
  });

  it("只认 Ctrl/⌘ 组合，Alt 组合不算", () => {
    expect(appZoomKeyAction({ ctrlKey: true, metaKey: false, altKey: false, key: "+" })).toBe(1);
    expect(appZoomKeyAction({ ctrlKey: false, metaKey: true, altKey: false, key: "-" })).toBe(-1);
    expect(appZoomKeyAction({ ctrlKey: true, metaKey: false, altKey: false, key: "0" })).toBe(0);
    expect(appZoomKeyAction({ ctrlKey: true, metaKey: false, altKey: true, key: "=" })).toBeNull();
    expect(
      appZoomKeyAction({ ctrlKey: false, metaKey: false, altKey: false, key: "=" }),
    ).toBeNull();
  });
});

describe("useAppZoomShortcuts", () => {
  it("Ctrl+= / Ctrl+- / Ctrl+0 改界面字号档", () => {
    renderHook(() => useAppZoomShortcuts());
    expect(press("=").defaultPrevented).toBe(true);
    expect(fontSize()).toBe("lg");
    press("-");
    press("-");
    expect(fontSize()).toBe("base");
    press("0");
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
  });

  it("Ctrl+滚轮满一档才动，向上放大", () => {
    renderHook(() => useAppZoomShortcuts());
    wheel(-APP_ZOOM_WHEEL_PX / 2);
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
    wheel(-APP_ZOOM_WHEEL_PX / 2);
    expect(fontSize()).toBe("lg");
    wheel(APP_ZOOM_WHEEL_PX * 2);
    expect(fontSize()).toBe("base");
    // 不带 Ctrl 的普通滚动不接管。
    expect(wheel(-APP_ZOOM_WHEEL_PX * 3, {}).defaultPrevented).toBe(false);
    expect(fontSize()).toBe("base");
  });

  it("持久化到 theme-storage", () => {
    renderHook(() => useAppZoomShortcuts());
    press("=");
    expect(localStorage.getItem("theme-storage")).toContain('"fontSize":"lg"');
  });

  it("媒体查看器（modal 标记）打开期间整体让出", () => {
    renderHook(() => useAppZoomShortcuts());
    render(<div role="dialog" {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.MODAL }} />);
    press("0", { ctrlKey: true });
    press("=");
    wheel(-APP_ZOOM_WHEEL_PX);
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
  });

  it("local 标记区域内的 Ctrl+滚轮让出，区域外照常；已 preventDefault 的事件让出", () => {
    renderHook(() => useAppZoomShortcuts());
    const { getByTestId } = render(
      <div>
        <div data-testid="canvas" {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.LOCAL }} />
        <div data-testid="outside" />
      </div>,
    );
    wheel(-APP_ZOOM_WHEEL_PX, { ctrlKey: true }, getByTestId("canvas"));
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
    wheel(-APP_ZOOM_WHEEL_PX, { ctrlKey: true }, getByTestId("outside"));
    expect(fontSize()).toBe("lg");

    const handled = (event: Event) => event.preventDefault();
    const outside = getByTestId("outside");
    outside.addEventListener("keydown", handled);
    press("=", { ctrlKey: true }, outside);
    expect(fontSize()).toBe("lg");
  });

  it("local 标记区域内的 Ctrl+= 也让出", () => {
    renderHook(() => useAppZoomShortcuts());
    const { getByTestId } = render(
      <div data-testid="grid" tabIndex={-1} {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.LOCAL }} />,
    );
    press("=", { ctrlKey: true }, getByTestId("grid"));
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
  });

  it("wheel 标记（macOS Word 文档区）只让出滚轮，⌘= 仍缩放整个应用", () => {
    renderHook(() => useAppZoomShortcuts());
    const { getByTestId } = render(
      <div data-testid="doc" tabIndex={-1} {...{ [APP_ZOOM_ATTR]: APP_ZOOM_OWNER.WHEEL }} />,
    );
    const doc = getByTestId("doc");
    wheel(-APP_ZOOM_WHEEL_PX, { metaKey: true }, doc);
    expect(fontSize()).toBe(DEFAULT_FONT_SIZE);
    press("=", { metaKey: true }, doc);
    expect(fontSize()).toBe("lg");
  });
});
