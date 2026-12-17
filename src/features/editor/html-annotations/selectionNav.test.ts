// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { HTML_ANNOTATION_MAX_TARGETS_UI } from "./constants";
import { navigateChild, navigateParent, toggleInSelection } from "./selectionNav";

const SIZE = 10;

/** jsdom 没有布局：给元素挂一个非零外接矩形；没挂的元素尺寸为零（视为无盒）。 */
function boxed<T extends Element>(el: T): T {
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: SIZE,
      height: SIZE,
      right: SIZE,
      bottom: SIZE,
      x: 0,
      y: 0,
    }) as DOMRect;
  return el;
}

function mount(html: string): HTMLElement {
  const host = boxed(document.createElement("div"));
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

function q(host: HTMLElement, selector: string): Element {
  const el = host.querySelector(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("toggleInSelection", () => {
  function siblings(count: number): Element[] {
    const host = mount("");
    return Array.from({ length: count }, () => host.appendChild(document.createElement("p")));
  }

  it("加入新元素返回新数组，不修改原数组", () => {
    const [a, b] = siblings(2);
    const list = [a];
    const result = toggleInSelection(list, b);
    expect(result).toEqual({ list: [a, b], overflow: false });
    expect(list).toEqual([a]);
  });

  it("已在选择里的元素被移出", () => {
    const [a, b, c] = siblings(3);
    expect(toggleInSelection([a, b, c], b)).toEqual({ list: [a, c], overflow: false });
  });

  it("超过上限时原样返回并标记 overflow", () => {
    const els = siblings(HTML_ANNOTATION_MAX_TARGETS_UI + 1);
    const full = els.slice(0, HTML_ANNOTATION_MAX_TARGETS_UI);
    const result = toggleInSelection(full, els[HTML_ANNOTATION_MAX_TARGETS_UI]);
    expect(result.overflow).toBe(true);
    expect(result.list).toBe(full);
    // 满额时移出仍然可以。
    expect(toggleInSelection(full, full[0]).list).toHaveLength(HTML_ANNOTATION_MAX_TARGETS_UI - 1);
  });

  it("新元素是已选元素的祖先：替换掉所有被它包含的已选元素，占第一个的位置", () => {
    const host = mount('<p id="x"></p><ul id="u"><li id="a"></li><li id="b"></li></ul>');
    const [x, u, a, b] = ["#x", "#u", "#a", "#b"].map((s) => q(host, s));
    expect(toggleInSelection([a, x, b], u)).toEqual({ list: [u, x], overflow: false });
  });

  it("新元素是已选元素的后代：替换掉该祖先", () => {
    const host = mount('<p id="x"></p><ul id="u"><li id="a"></li></ul>');
    const [x, u, a] = ["#x", "#u", "#a"].map((s) => q(host, s));
    expect(toggleInSelection([x, u], a)).toEqual({ list: [x, a], overflow: false });
  });

  it("满额时替换不算溢出", () => {
    const host = mount('<ul id="u"><li id="a"></li></ul>');
    const [u, a] = ["#u", "#a"].map((s) => q(host, s));
    const others = Array.from({ length: HTML_ANNOTATION_MAX_TARGETS_UI - 1 }, () =>
      host.appendChild(document.createElement("p")),
    );
    const result = toggleInSelection([u, ...others], a, HTML_ANNOTATION_MAX_TARGETS_UI);
    expect(result).toEqual({ list: [a, ...others], overflow: false });
  });
});

describe("navigateParent / navigateChild", () => {
  it("上去再下来回到原来的子元素（不是第一个子元素）", () => {
    const host = mount('<ul id="u"><li id="a"></li><li id="b"></li></ul>');
    const [u, b] = ["#u", "#b"].map((s) => boxed(q(host, s)));
    boxed(q(host, "#a"));
    const up = navigateParent(b, []);
    expect(up).toEqual({ el: u, history: [b] });
    const up2 = navigateParent(u, up.history);
    expect(up2).toEqual({ el: host, history: [b, u] });
    const down = navigateChild(host, up2.history);
    expect(down).toEqual({ el: u, history: [b] });
    expect(navigateChild(u, down.history)).toEqual({ el: b, history: [] });
  });

  it("没有历史时取第一个有盒子的子元素", () => {
    const host = mount('<ul id="u"><li id="a"></li><li id="b"></li></ul>');
    const [u, , b] = ["#u", "#a", "#b"].map((s) => q(host, s));
    boxed(u);
    boxed(b);
    // #a 零尺寸被跳过。
    expect(navigateChild(u, [])).toEqual({ el: b, history: [] });
  });

  it("历史栈顶不是当前元素的子元素时视为过期，改取第一个子元素", () => {
    const host = mount('<div id="d"><span id="s"></span></div><p id="p"></p>');
    const [d, s, p] = ["#d", "#s", "#p"].map((x) => boxed(q(host, x)));
    expect(navigateChild(d, [p])).toEqual({ el: s, history: [] });
  });

  it("向上跳过 display: contents 与零尺寸的祖先", () => {
    const host = mount(
      '<section id="sec"><div id="c" style="display: contents"><div id="z"><b id="leaf"></b></div></div></section>',
    );
    const [sec, , leaf] = ["#sec", "#c", "#leaf"].map((s) => boxed(q(host, s)));
    // #c 是 display: contents，#z 零尺寸：都不算一层。
    const up = navigateParent(leaf, []);
    expect(up).toEqual({ el: sec, history: [leaf] });
    expect(navigateChild(sec, up.history)).toEqual({ el: leaf, history: [] });
    // 没有历史时向下同样穿过无盒元素。
    expect(navigateChild(sec, [])).toEqual({ el: leaf, history: [] });
  });

  it("到 body 之下最高的元素后不再向上", () => {
    const host = mount('<p id="p"></p>');
    const p = boxed(q(host, "#p"));
    const up = navigateParent(p, []);
    expect(up.el).toBe(host);
    // host 的父元素是 body：停在原地，历史不变。
    expect(navigateParent(host, up.history)).toEqual({ el: host, history: [p] });
  });

  it("没有有盒子的子元素时停在原地", () => {
    const host = mount('<p id="p"><i id="i"></i></p>');
    const p = boxed(q(host, "#p"));
    expect(navigateChild(p, [])).toEqual({ el: p, history: [] });
  });
});
