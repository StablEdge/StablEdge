// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { holdElementPosition, isPositionHeld } from "./elementPositionHold";

function rectAt(el: HTMLElement, top: () => number): void {
  el.getBoundingClientRect = () => ({ top: top() }) as DOMRect;
}

describe("holdElementPosition", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keep() 把元素顶的位移补回滚动容器", () => {
    const container = document.createElement("div");
    const element = document.createElement("div");
    container.append(element);
    document.body.append(container);
    let top = 100;
    rectAt(element, () => top - container.scrollTop);
    container.scrollTop = 0;
    const hold = holdElementPosition(container, element);
    top = 130; // 上方长出 30px，元素被推下去
    hold.keep();
    expect(container.scrollTop).toBe(30);
    hold.release();
  });

  it("可传入变化之前量的位置", () => {
    const container = document.createElement("div");
    const element = document.createElement("div");
    rectAt(element, () => 140 - container.scrollTop);
    const hold = holdElementPosition(container, element, 100);
    hold.keep();
    expect(container.scrollTop).toBe(40);
    hold.release();
  });

  it("持有期间 isPositionHeld 为真并关掉浏览器滚动锚定，全部交还后复原", () => {
    const container = document.createElement("div");
    const element = document.createElement("div");
    rectAt(element, () => 0);
    container.style.overflowAnchor = "auto";
    const a = holdElementPosition(container, element);
    const b = holdElementPosition(container, element);
    expect(isPositionHeld(container)).toBe(true);
    expect(container.style.overflowAnchor).toBe("none");
    a.release();
    a.release(); // 重复交还不多减
    expect(isPositionHeld(container)).toBe(true);
    b.release();
    expect(isPositionHeld(container)).toBe(false);
    expect(container.style.overflowAnchor).toBe("auto");
    expect(isPositionHeld(null)).toBe(false);
  });

  it("交还之后 keep() 不再改 scrollTop", () => {
    const container = document.createElement("div");
    const element = document.createElement("div");
    let top = 0;
    rectAt(element, () => top);
    const hold = holdElementPosition(container, element);
    hold.release();
    top = 50;
    hold.keep();
    expect(container.scrollTop).toBe(0);
  });
});
