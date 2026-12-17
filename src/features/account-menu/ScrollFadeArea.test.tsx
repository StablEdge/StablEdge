import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import {
  ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX,
  ACCOUNT_MENU_SCROLL_FADE_PX,
  SCROLL_AREA_MAX_HEIGHT_VAR,
  SCROLL_FADE_BOTTOM_VAR,
  SCROLL_FADE_TOP_VAR,
} from "./constants";
import { ScrollFadeArea } from "./ScrollFadeArea";
import { readScrollEdges } from "./useScrollEdges";

const VIEW_HEIGHT = 100;
const CONTENT_HEIGHT = 300;
const FADE = `${ACCOUNT_MENU_SCROLL_FADE_PX}px`;
const NO_FADE = "0px";

function setMetrics(el: HTMLElement, scrollTop: number, scrollHeight = CONTENT_HEIGHT) {
  Object.defineProperty(el, "clientHeight", { configurable: true, value: VIEW_HEIGHT });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  el.scrollTop = scrollTop;
  fireEvent.scroll(el);
}

function fades(el: HTMLElement) {
  return [
    el.style.getPropertyValue(SCROLL_FADE_TOP_VAR),
    el.style.getPropertyValue(SCROLL_FADE_BOTTOM_VAR),
  ];
}

describe("readScrollEdges", () => {
  it("内容不溢出时两侧都不能滚", () => {
    expect(readScrollEdges({ scrollTop: 0, scrollHeight: 80, clientHeight: 100 })).toEqual({
      canScrollUp: false,
      canScrollDown: false,
    });
  });

  it("在顶部只能往下滚，在底部只能往上滚", () => {
    expect(readScrollEdges({ scrollTop: 0, scrollHeight: 300, clientHeight: 100 })).toEqual({
      canScrollUp: false,
      canScrollDown: true,
    });
    expect(readScrollEdges({ scrollTop: 200, scrollHeight: 300, clientHeight: 100 })).toEqual({
      canScrollUp: true,
      canScrollDown: false,
    });
  });

  it("亚像素误差内视为已到边缘", () => {
    const almost = 200 - ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX / 2;
    expect(
      readScrollEdges({ scrollTop: almost, scrollHeight: 300, clientHeight: 100 }).canScrollDown,
    ).toBe(false);
    expect(
      readScrollEdges({
        scrollTop: ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX / 2,
        scrollHeight: 300,
        clientHeight: 100,
      }).canScrollUp,
    ).toBe(false);
  });
});

describe("ScrollFadeArea", () => {
  it("随滚动位置切换上下遮罩：顶部只遮底边，中间两侧都遮，底部只遮顶边", () => {
    render(
      <ScrollFadeArea testId="area">
        <div>content</div>
      </ScrollFadeArea>,
    );
    const area = screen.getByTestId("area");
    expect(fades(area)).toEqual([NO_FADE, NO_FADE]);

    setMetrics(area, 0);
    expect(fades(area)).toEqual([NO_FADE, FADE]);
    expect(area.dataset.fadeBottom).toBe("true");

    setMetrics(area, 100);
    expect(fades(area)).toEqual([FADE, FADE]);

    setMetrics(area, CONTENT_HEIGHT - VIEW_HEIGHT);
    expect(fades(area)).toEqual([FADE, NO_FADE]);
    expect(area.dataset.fadeTop).toBe("true");
    expect(area.dataset.fadeBottom).toBe("false");
  });

  it("内容装得下时不挂遮罩", () => {
    render(
      <ScrollFadeArea testId="area">
        <div>content</div>
      </ScrollFadeArea>,
    );
    const area = screen.getByTestId("area");
    setMetrics(area, 0, VIEW_HEIGHT);
    expect(fades(area)).toEqual([NO_FADE, NO_FADE]);
  });

  it("自定义渐隐高度：未到底时挂在底边，滚到底后底边去掉", () => {
    const customFade = "calc(16px * 0.5)";
    render(
      <ScrollFadeArea testId="area" fadeSize={customFade}>
        <div>content</div>
      </ScrollFadeArea>,
    );
    const area = screen.getByTestId("area");
    setMetrics(area, 0);
    expect(fades(area)).toEqual([NO_FADE, customFade]);

    setMetrics(area, CONTENT_HEIGHT - VIEW_HEIGHT);
    expect(fades(area)).toEqual([customFade, NO_FADE]);
    expect(area.dataset.fadeBottom).toBe("false");
  });

  it("给了限高才下发限高变量", () => {
    const { rerender } = render(<ScrollFadeArea testId="area">x</ScrollFadeArea>);
    expect(screen.getByTestId("area").style.getPropertyValue(SCROLL_AREA_MAX_HEIGHT_VAR)).toBe("");
    rerender(
      <ScrollFadeArea testId="area" maxHeight="120px">
        x
      </ScrollFadeArea>,
    );
    expect(screen.getByTestId("area").style.getPropertyValue(SCROLL_AREA_MAX_HEIGHT_VAR)).toBe(
      "120px",
    );
  });
});
