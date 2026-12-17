import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIND_HIGHLIGHT_CURRENT, FIND_HIGHLIGHT_MATCH, FIND_SEGMENT_ATTR } from "./constants";
import { findRangesInRoot } from "./domTextRanges";
import { FindPainter } from "./findPainter";
import { normalizeNeedle } from "./searchText";
import {
  flushFrames,
  installFakeHighlights,
  type InstalledHighlights,
} from "./__tests__/fakeHighlights";

let fake: InstalledHighlights;
let container: HTMLDivElement;

function mount(html: string): HTMLDivElement {
  container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  return container;
}

function seg(id: string, inner: string): string {
  return `<div ${FIND_SEGMENT_ATTR}="${id}">${inner}</div>`;
}

beforeEach(() => {
  fake = installFakeHighlights();
});

afterEach(() => {
  fake.uninstall();
  container?.remove();
});

describe("findRangesInRoot", () => {
  it("中文按子串匹配，大小写不敏感的英文", () => {
    const root = mount(seg("s1", "<p>检索框里检索 Find FIND find</p>")).firstElementChild!;
    expect(findRangesInRoot(root, normalizeNeedle("检索")).map(String)).toEqual(["检索", "检索"]);
    expect(findRangesInRoot(root, normalizeNeedle("fInD")).map(String)).toEqual([
      "Find",
      "FIND",
      "find",
    ]);
  });

  it("关键词跨多个语法高亮 token，Range 覆盖完整关键词", () => {
    const code =
      '<pre><code><span class="token keyword">const</span> <span class="token function">fooBar</span><span class="token punctuation">(</span></code></pre>';
    const root = mount(seg("s1", code)).firstElementChild!;
    const ranges = findRangesInRoot(root, normalizeNeedle("const foo"));
    expect(ranges.map(String)).toEqual(["const foo"]);
  });

  it("链接文字里的命中，跨加粗节点", () => {
    const root = mount(
      seg("s1", '<p>看 <a href="https://x.dev/docs">官方 <b>docs</b> 链接</a></p>'),
    ).firstElementChild!;
    expect(findRangesInRoot(root, normalizeNeedle("官方 docs")).map(String)).toEqual(["官方 docs"]);
    // 链接地址不是可见文字，不命中。
    expect(findRangesInRoot(root, normalizeNeedle("x.dev"))).toHaveLength(0);
  });

  it("跳过按钮等界面文字，跨块文字不拼成假命中", () => {
    const root = mount(
      seg("s1", "<p>ab</p><p>cd</p><button>abcd</button><span aria-hidden='true'>abcd</span>"),
    ).firstElementChild!;
    expect(findRangesInRoot(root, normalizeNeedle("bc"))).toHaveLength(0);
    expect(findRangesInRoot(root, normalizeNeedle("cd"))).toHaveLength(1);
  });
});

describe("FindPainter", () => {
  it("只高亮关键词：其它命中与当前命中分两层，计数正确", () => {
    const box = mount(seg("s1", "<p>foo bar foo</p>") + seg("s2", "<p>FOO</p>"));
    const painter = new FindPainter("t", box, "foo");
    painter.setCurrent("s1", 1);
    expect(fake.currentText()).toBe("foo");
    expect(fake.matchTexts()).toHaveLength(2);
    expect(painter.rangesFor("s1")).toHaveLength(2);
    expect(painter.currentRange()).toBe(painter.rangesFor("s1")[1]);
    expect(fake.registry.get(FIND_HIGHLIGHT_CURRENT)?.priority).toBeGreaterThan(
      fake.registry.get(FIND_HIGHLIGHT_MATCH)?.priority ?? 0,
    );
    painter.dispose();
  });

  it("高亮不改动代码块（语法高亮）的 DOM", () => {
    const code =
      '<pre class="language-ts"><code><span class="token keyword">const</span> <span class="token constant">FOO</span> <span class="token operator">=</span> <span class="token number">1</span></code></pre>';
    const box = mount(seg("s1", code));
    const before = box.innerHTML;
    const painter = new FindPainter("t", box, "foo");
    painter.setCurrent("s1", 0);
    expect(fake.currentText()).toBe("FOO");
    expect(box.innerHTML).toBe(before);
    expect(box.querySelectorAll("mark")).toHaveLength(0);
    painter.dispose();
  });

  it("流式追加内容后增量更新命中，当前命中不变", async () => {
    const box = mount(seg("s1", "<p>alpha beta</p>") + seg("s2", "<p>beta</p>"));
    const painter = new FindPainter("t", box, "beta");
    painter.setCurrent("s2", 0);
    const currentBefore = painter.currentRange();
    expect(fake.matchTexts()).toHaveLength(1);

    const text = box.querySelector(`[${FIND_SEGMENT_ATTR}="s1"] p`)!.firstChild as Text;
    text.appendData(" beta gamma beta");
    await flushFrames();

    expect(painter.rangesFor("s1")).toHaveLength(3);
    expect(fake.matchTexts()).toHaveLength(3);
    // s2 没变：缓存的 Range 原样复用，当前命中还是同一个。
    expect(painter.currentRange()).toBe(currentBefore);
    painter.dispose();
  });

  it("新挂载的段落（窗口加载 / 折叠展开）也会被扫描", async () => {
    const box = mount(seg("s1", "<p>none</p>"));
    const painter = new FindPainter("t", box, "hit");
    expect(fake.matchTexts()).toHaveLength(0);
    box.insertAdjacentHTML("beforeend", seg("s2", "<p>hit and hit</p>"));
    await flushFrames();
    expect(painter.rangesFor("s2")).toHaveLength(2);
    painter.dispose();
  });

  it("dispose 后清除所有高亮", () => {
    const box = mount(seg("s1", "<p>foo</p>"));
    const painter = new FindPainter("t", box, "foo");
    painter.setCurrent("s1", 0);
    expect(fake.registry.size).toBeGreaterThan(0);
    painter.dispose();
    expect(fake.registry.size).toBe(0);
  });
});
