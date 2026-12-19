import { afterEach, describe, expect, it } from "vitest";
import { installMacScrollbarHover } from "./macScrollbarHover";

/** 记录 overflowY 被改写的次数（每次 refresh 先写 hidden 再还原）。 */
function spyOverflow(el: HTMLElement): string[] {
  const writes: string[] = [];
  const style = el.style;
  let value = style.overflowY;
  Object.defineProperty(style, "overflowY", {
    configurable: true,
    get: () => value,
    set: (v: string) => {
      writes.push(v);
      value = v;
    },
  });
  return writes;
}

describe("installMacScrollbarHover", () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.innerHTML = "";
  });

  it("refreshes the hover scroller when the pointer enters or leaves it", () => {
    document.body.innerHTML =
      '<div id="out"></div><div id="s" class="sd-hover-scroll"><span id="c1"></span><span id="c2"></span></div>';
    const scroller = document.getElementById("s")!;
    const writes = spyOverflow(scroller);
    uninstall = installMacScrollbarHover(document);
    const out = document.getElementById("out")!;
    const c1 = document.getElementById("c1")!;
    const c2 = document.getElementById("c2")!;

    c1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: out }));
    expect(writes).toEqual(["hidden", ""]);

    // 容器内部子元素之间移动：不刷新。
    c1.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: c2 }));
    c2.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: c1 }));
    expect(writes).toHaveLength(2);

    c2.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: out }));
    expect(writes).toEqual(["hidden", "", "hidden", ""]);
  });

  it("also covers the sidebar thread list and ignores other elements", () => {
    document.body.innerHTML =
      '<div id="t" class="sd-sidebar-thread-scroll"><i id="x"></i></div><div id="plain"><b id="y"></b></div>';
    const thread = document.getElementById("t")!;
    const plain = document.getElementById("plain")!;
    const threadWrites = spyOverflow(thread);
    const plainWrites = spyOverflow(plain);
    uninstall = installMacScrollbarHover(document);

    document.getElementById("x")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    document.getElementById("y")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(threadWrites).toEqual(["hidden", ""]);
    expect(plainWrites).toEqual([]);
  });
});
