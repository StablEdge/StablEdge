// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  OVERLAY_PANEL_ATTR,
  overlayMaxWidthWithin,
  overlayPanelBounds,
  resolveOverlayPanel,
} from "./panelBoundary";

function placeAt(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** 窗口里 600~1000 是对话列，里面有一个按钮。 */
function mountPanel(): { panel: HTMLElement; button: HTMLElement } {
  const panel = document.createElement("div");
  panel.setAttribute(OVERLAY_PANEL_ATTR, "");
  placeAt(panel, 600, 0, 400, 700);
  const button = document.createElement("button");
  panel.appendChild(button);
  document.body.appendChild(panel);
  return { panel, button };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("overlayPanelBounds", () => {
  it("锚点在面板里：取面板矩形，和视口取交集", () => {
    const { panel, button } = mountPanel();
    expect(resolveOverlayPanel(button)).toBe(panel);
    expect(overlayPanelBounds(button)).toEqual({
      left: 600,
      top: 0,
      width: Math.min(400, window.innerWidth - 600),
      height: Math.min(700, window.innerHeight),
    });
  });

  it("找不到面板、面板不可见：退回整个视口", () => {
    const viewport = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const loose = document.createElement("button");
    document.body.appendChild(loose);
    expect(overlayPanelBounds(loose)).toEqual(viewport);
    expect(overlayPanelBounds(null)).toEqual(viewport);
    const { panel, button } = mountPanel();
    placeAt(panel, 0, 0, 0, 0);
    expect(overlayPanelBounds(button)).toEqual(viewport);
  });
});

describe("overlayMaxWidthWithin", () => {
  const panel = { left: 600, top: 0, width: 400, height: 700 };
  const nearRight = { left: 940, right: 970 };

  it("右对齐：最多往左伸到面板左边（留白 8）", () => {
    expect(overlayMaxWidthWithin("topRight", nearRight, panel)).toBe(970 - 608);
    expect(overlayMaxWidthWithin("bottom-end", nearRight, panel)).toBe(970 - 608);
  });

  it("左对齐：往右伸到面板右边", () => {
    expect(overlayMaxWidthWithin("bottomLeft", nearRight, panel)).toBe(992 - 940);
  });

  it("居中（含默认 top）：取两边较小的一半乘二", () => {
    expect(overlayMaxWidthWithin(undefined, nearRight, panel)).toBe(2 * (992 - 955));
    expect(overlayMaxWidthWithin("top", { left: 780, right: 820 }, panel)).toBe(384);
  });

  it("left / right：取那一侧的空间", () => {
    expect(overlayMaxWidthWithin("left", nearRight, panel)).toBe(940 - 608);
    expect(overlayMaxWidthWithin("rightTop", { left: 620, right: 650 }, panel)).toBe(992 - 650);
  });

  it("不超过面板宽减两侧留白，空间为负时是 0", () => {
    expect(overlayMaxWidthWithin("topRight", { left: 2000, right: 2100 }, panel)).toBe(384);
    expect(overlayMaxWidthWithin("left", { left: 600, right: 640 }, panel)).toBe(0);
  });
});
