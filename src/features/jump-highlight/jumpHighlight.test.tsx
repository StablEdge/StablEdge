// @vitest-environment jsdom
/**
 * 跳转落点高亮的两种落点（11-22 用户：系统卡片跳到对话的聚焦也对齐气泡）：
 * - 用户消息：段落根里有圆角面板，面板自己的底色闪一下（surface）；
 * - Agent 回复：没有气泡，按 block 在内容下垫一层圆角底色，元素自身的盒子不动。
 * 时长取自 JUMP_HIGHLIGHT_MS；jsdom 不做布局，只能比对级联后的盒模型属性与 ::before 规则。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIND_SEGMENT_ATTR } from "../conversation-find/constants";
import { USER_BUBBLE_SURFACE_ATTR } from "../chat/question-nav/jumpTarget";
import {
  JUMP_HIGHLIGHT_ATTR,
  JUMP_HIGHLIGHT_DURATION_VAR,
  JUMP_HIGHLIGHT_KIND,
  JUMP_HIGHLIGHT_MS,
  JUMP_HIGHLIGHT_TOKEN,
} from "./constants";
import { jumpHighlightTarget, useJumpHighlight } from "./jumpHighlight";

const CSS = readFileSync(resolve("src/features/jump-highlight/jumpHighlight.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
/** 决定内容位置与宽度的盒模型属性：高亮前后必须一致。 */
const BOX_PROPS = [
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "transform",
  "display",
  "box-sizing",
] as const;

function boxOf(element: HTMLElement): Record<string, string> {
  const style = getComputedStyle(element);
  return Object.fromEntries(BOX_PROPS.map((prop) => [prop, style.getPropertyValue(prop)]));
}

/** 用户消息：段落根 > 圆角面板 > 正文。 */
function userMessage() {
  const root = document.createElement("div");
  root.setAttribute(FIND_SEGMENT_ATTR, "u1");
  const surface = document.createElement("div");
  surface.setAttribute(USER_BUBBLE_SURFACE_ATTR, "");
  surface.textContent = "用户的问题";
  root.appendChild(surface);
  document.body.appendChild(root);
  return { root, surface };
}

/** Agent 回复：段落根就是正文块，没有气泡。 */
function agentReply() {
  const root = document.createElement("div");
  root.className = "sd-prose";
  root.setAttribute(FIND_SEGMENT_ATTR, "a1");
  root.innerHTML = "<p>Agent 的回复</p>";
  document.body.appendChild(root);
  return { root };
}

function ruleBody(selector: string): string | undefined {
  return [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(
    ([, head]) => head.trim() === selector,
  )?.[2];
}

beforeEach(() => {
  vi.useFakeTimers();
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
});

afterEach(() => {
  vi.useRealTimers();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("用户消息落点", () => {
  it("闪段落根里的圆角面板底色，时长取自常量，到时摘掉；面板与外层的盒子都不变", () => {
    const { root, surface } = userMessage();
    expect(jumpHighlightTarget(root)).toEqual({
      element: surface,
      kind: JUMP_HIGHLIGHT_KIND.SURFACE,
    });
    const before = { root: boxOf(root), surface: boxOf(surface) };
    const { result } = renderHook(() => useJumpHighlight());

    act(() => result.current.flash([root]));
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(surface.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe(
      `${JUMP_HIGHLIGHT_MS}ms`,
    );
    expect(root.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect({ root: boxOf(root), surface: boxOf(surface) }).toEqual(before);

    act(() => void vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS - 1));
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    act(() => void vi.advanceTimersByTime(1));
    expect(surface.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(surface.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe("");
  });
});

describe("Agent 回复落点", () => {
  it("按 block 标在正文块上，时长取自常量，到时摘掉；元素的边距、宽高、偏移都不变", () => {
    const { root } = agentReply();
    expect(jumpHighlightTarget(root)).toEqual({ element: root, kind: JUMP_HIGHLIGHT_KIND.BLOCK });
    const before = boxOf(root);
    const { result } = renderHook(() => useJumpHighlight());

    act(() => result.current.flash([root]));
    expect(root.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.BLOCK);
    expect(root.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe(`${JUMP_HIGHLIGHT_MS}ms`);
    // 只多了 position: relative（不带偏移，不移动内容）与 isolation，盒模型属性原样。
    expect(getComputedStyle(root).position).toBe("relative");
    expect(boxOf(root)).toEqual(before);

    act(() => void vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS - 1));
    expect(root.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.BLOCK);
    act(() => void vi.advanceTimersByTime(1));
    expect(root.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(root.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe("");
  });

  it("圆角底色画在绝对定位的 ::before 上：用 token 外扩、垫在内容下面、不接收点击", () => {
    const block = `[${JUMP_HIGHLIGHT_ATTR}="${JUMP_HIGHLIGHT_KIND.BLOCK}"]`;
    const host = ruleBody(block);
    expect(host).toBeDefined();
    // 元素自身只设定位上下文，不碰任何影响尺寸或位置的属性。
    expect(host).not.toMatch(/margin|padding|width|height|inset|top|left|right|bottom|transform/);
    const layer = ruleBody(`${block}::before`);
    expect(layer).toMatch(/position:\s*absolute;/);
    expect(layer).toMatch(
      new RegExp(`inset-inline:\\s*calc\\(var\\(${JUMP_HIGHLIGHT_TOKEN.PAD_X}\\) \\* -1\\);`),
    );
    expect(layer).toMatch(
      new RegExp(`inset-block:\\s*calc\\(var\\(${JUMP_HIGHLIGHT_TOKEN.PAD_Y}\\) \\* -1\\);`),
    );
    expect(layer).toMatch(new RegExp(`border-radius:\\s*var\\(${JUMP_HIGHLIGHT_TOKEN.RADIUS}\\);`));
    expect(layer).toMatch(/z-index:\s*-1;/);
    expect(layer).toMatch(/pointer-events:\s*none;/);
    expect(layer).toMatch(
      new RegExp(
        `animation:\\s*sd-jump-highlight-out var\\(${JUMP_HIGHLIGHT_DURATION_VAR}\\) ease-in forwards;`,
      ),
    );
  });

  it("同一段的多个渲染根（流式拆块）各自标一次，stop 立即全部摘掉", () => {
    const first = agentReply().root;
    const second = agentReply().root;
    const { result } = renderHook(() => useJumpHighlight());
    act(() => result.current.flash([first, second, first]));
    expect(document.querySelectorAll(`[${JUMP_HIGHLIGHT_ATTR}]`)).toHaveLength(2);
    act(() => result.current.stop());
    expect(document.querySelectorAll(`[${JUMP_HIGHLIGHT_ATTR}]`)).toHaveLength(0);
  });
});
