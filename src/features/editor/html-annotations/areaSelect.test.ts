// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { pickAreaHint } from "./areaSelect";
import { AREA_HINT_MAX_AREA_RATIO } from "./constants";
import type { BoxRect } from "./geometry";

/** jsdom 没有布局：按视口坐标给元素挂一个固定外接矩形。 */
function place(el: Element, box: BoxRect): Element {
  const { left, top, width, height } = box;
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
    }) as DOMRect;
  return el;
}

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  place(host, { left: 0, top: 0, width: 1000, height: 2000 });
  return host;
}

function q(host: HTMLElement, selector: string): Element {
  const el = host.querySelector(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

function hitAt(el: Element | null): void {
  document.elementFromPoint = () => el;
}

const originalElementFromPoint = document.elementFromPoint;

afterEach(() => {
  document.body.innerHTML = "";
  document.elementFromPoint = originalElementFromPoint;
});

describe("pickAreaHint", () => {
  it("框住两个兄弟元素取它们的父元素", () => {
    const host = mount('<ul id="list"><li id="a">a</li><li id="b">b</li></ul>');
    const list = place(q(host, "#list"), { left: 10, top: 10, width: 200, height: 100 });
    place(q(host, "#a"), { left: 10, top: 10, width: 200, height: 50 });
    place(q(host, "#b"), { left: 10, top: 60, width: 200, height: 50 });
    const frame = { left: 0, top: 0, width: 220, height: 120 };
    expect(pickAreaHint(document, frame)).toBe(list);
  });

  it("框住单个元素取该元素", () => {
    const host = mount('<p id="p">hi <b id="b">x</b></p><p id="q">y</p>');
    const p = place(q(host, "#p"), { left: 10, top: 10, width: 200, height: 40 });
    place(q(host, "#b"), { left: 30, top: 20, width: 20, height: 20 });
    place(q(host, "#q"), { left: 10, top: 60, width: 200, height: 40 });
    expect(pickAreaHint(document, { left: 5, top: 5, width: 210, height: 50 })).toBe(p);
  });

  it("框在段落内部没有元素完全落入：取中心命中、能包住框的最小元素", () => {
    const host = mount('<section id="s"><p id="p">long text <i id="i">it</i></p></section>');
    place(q(host, "#s"), { left: 0, top: 0, width: 400, height: 300 });
    const p = place(q(host, "#p"), { left: 10, top: 10, width: 300, height: 100 });
    const i = place(q(host, "#i"), { left: 40, top: 40, width: 30, height: 20 });
    hitAt(i);
    // 框只盖住 <i> 的一部分（没有元素完全落入）；<i> 包不住框，向上取到 <p>。
    expect(pickAreaHint(document, { left: 50, top: 30, width: 150, height: 60 })).toBe(p);
  });

  it("display: contents 与零尺寸元素被跳过，LCA 落到有盒子的祖先", () => {
    const host = mount(
      '<div id="card"><div id="wrap" style="display: contents"><span id="a">a</span><span id="b">b</span></div><em id="z"></em></div>',
    );
    const card = place(q(host, "#card"), { left: 0, top: 0, width: 130, height: 40 });
    place(q(host, "#wrap"), { left: 0, top: 0, width: 130, height: 40 });
    place(q(host, "#a"), { left: 10, top: 10, width: 50, height: 20 });
    place(q(host, "#b"), { left: 70, top: 10, width: 50, height: 20 });
    // #z 零尺寸（未挂矩形），即使坐标落在框里也不参与。
    const frame = { left: 5, top: 5, width: 120, height: 30 };
    expect(pickAreaHint(document, frame)).toBe(card);
  });

  it("只有零尺寸元素落在框内时不把它当候选，走中心兜底", () => {
    const host = mount('<div id="box"><em id="z"></em></div>');
    const box = place(q(host, "#box"), { left: 0, top: 0, width: 100, height: 100 });
    hitAt(q(host, "#z"));
    expect(pickAreaHint(document, { left: 10, top: 10, width: 50, height: 50 })).toBe(box);
  });

  it("框跨两个 section 取共同祖先", () => {
    const host = mount(
      '<main id="m"><section id="s1"><h2 id="h1">A</h2></section><section id="s2"><h2 id="h2">B</h2></section></main>',
    );
    const main = place(q(host, "#m"), { left: 0, top: 0, width: 200, height: 400 });
    place(q(host, "#s1"), { left: 0, top: 0, width: 200, height: 200 });
    place(q(host, "#s2"), { left: 0, top: 200, width: 200, height: 200 });
    place(q(host, "#h1"), { left: 10, top: 150, width: 100, height: 30 });
    place(q(host, "#h2"), { left: 10, top: 210, width: 100, height: 30 });
    expect(pickAreaHint(document, { left: 0, top: 140, width: 180, height: 120 })).toBe(main);
  });

  it("LCA 是 body 时返回 null", () => {
    const a = place(document.createElement("div"), { left: 0, top: 0, width: 50, height: 50 });
    const b = place(document.createElement("div"), { left: 60, top: 0, width: 50, height: 50 });
    document.body.append(a, b);
    expect(pickAreaHint(document, { left: 0, top: 0, width: 120, height: 60 })).toBeNull();
  });

  it("中心兜底一路到 body 也返回 null", () => {
    hitAt(document.body);
    expect(pickAreaHint(document, { left: 0, top: 0, width: 10, height: 10 })).toBeNull();
  });

  it("候选面积超过框面积 × 阈值时返回 null", () => {
    const host = mount('<div id="big"><span id="s">x</span></div>');
    const frameArea = 100 * 100;
    const side = Math.ceil(Math.sqrt(frameArea * AREA_HINT_MAX_AREA_RATIO)) + 1;
    place(q(host, "#big"), { left: 0, top: 0, width: side, height: side });
    place(q(host, "#s"), { left: 300, top: 300, width: 5, height: 5 });
    hitAt(q(host, "#big"));
    expect(pickAreaHint(document, { left: 10, top: 10, width: 100, height: 100 })).toBeNull();
    // 放宽阈值后同一个候选可以作为提示。
    const loose = { maxAreaRatio: AREA_HINT_MAX_AREA_RATIO * AREA_HINT_MAX_AREA_RATIO };
    expect(pickAreaHint(document, { left: 10, top: 10, width: 100, height: 100 }, loose)).toBe(
      q(host, "#big"),
    );
  });

  it("元素数超过扫描上限时不扫描，走中心兜底", () => {
    const host = mount('<ul id="list"><li id="a"><b id="k">k</b> text</li></ul>');
    place(q(host, "#list"), { left: 10, top: 10, width: 200, height: 100 });
    const a = place(q(host, "#a"), { left: 10, top: 10, width: 200, height: 50 });
    const k = place(q(host, "#k"), { left: 20, top: 20, width: 10, height: 10 });
    hitAt(k);
    const frame = { left: 15, top: 15, width: 100, height: 30 };
    // 正常扫描：<b> 完全落在框内 → 提示 <b>。
    expect(pickAreaHint(document, frame)).toBe(k);
    // 超过上限：不扫描，中心命中 <b> 包不住框，向上取到 <li>。
    expect(pickAreaHint(document, frame, { maxScanElements: 1 })).toBe(a);
  });

  it("空框没有提示", () => {
    mount("<p>x</p>");
    expect(pickAreaHint(document, { left: 0, top: 0, width: 0, height: 10 })).toBeNull();
  });
});
