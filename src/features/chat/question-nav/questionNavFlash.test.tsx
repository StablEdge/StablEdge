// @vitest-environment jsdom
/**
 * 问题导航落定高亮（11-22 用户：「我要的是背景颜色不是框的底部」；同日要求所有跳转入口对齐）：
 * - useRoundFlash 走公共跳转高亮，把面板标记打在气泡圆角面板上，不打在外层；
 *   时长与到时摘掉的时机取自 JUMP_HIGHLIGHT_MS；
 * - 对话内查找的一次性跳转与导航共用同一套标记，不再有各自的描边属性；
 * - jumpHighlight.css 的规则只换底色：用 var(--jump-highlight-bg)，没有 border / outline /
 *   box-shadow，token 亮暗两套主题都有定义。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIND_SEGMENT_ATTR } from "../../conversation-find/constants";
import {
  JUMP_HIGHLIGHT_ATTR,
  JUMP_HIGHLIGHT_DURATION_VAR,
  JUMP_HIGHLIGHT_KIND,
  JUMP_HIGHLIGHT_MS,
  JUMP_HIGHLIGHT_TOKEN,
} from "../../jump-highlight/constants";
import { markJumpHighlight } from "../../jump-highlight/jumpHighlight";
import { MODEL_SWITCH_DIVIDER_ATTR, USER_BUBBLE_SURFACE_ATTR } from "./jumpTarget";
import { useRoundFlash } from "./useJumpLanding";

const TOKEN = JUMP_HIGHLIGHT_TOKEN.BG;
const SURFACE = `[${JUMP_HIGHLIGHT_ATTR}="${JUMP_HIGHLIGHT_KIND.SURFACE}"]`;

/** 轮次 > 气泡外层（data-anchor-role）> 圆角面板，可选在轮次顶部放一条模型切换分割线。 */
function makeRound(withDivider = false) {
  const round = document.createElement("div");
  const divider = document.createElement("div");
  divider.setAttribute(MODEL_SWITCH_DIVIDER_ATTR, "");
  if (withDivider) round.appendChild(divider);
  const bubble = document.createElement("div");
  bubble.dataset.anchorRole = "user";
  const surface = document.createElement("div");
  surface.setAttribute(USER_BUBBLE_SURFACE_ATTR, "");
  bubble.appendChild(surface);
  round.appendChild(bubble);
  document.body.appendChild(round);
  return { round, bubble, surface, divider };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("useRoundFlash 底色高亮标记", () => {
  it("标记与时长变量打在圆角面板上，外层不带；到时摘掉", () => {
    const { round, bubble, surface } = makeRound();
    const { result } = renderHook(() => useRoundFlash());

    act(() => result.current(round));
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(surface.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe(
      `${JUMP_HIGHLIGHT_MS}ms`,
    );
    expect(bubble.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(bubble.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe("");

    act(() => void vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS - 1));
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    act(() => void vi.advanceTimersByTime(1));
    expect(surface.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(surface.style.getPropertyValue(JUMP_HIGHLIGHT_DURATION_VAR)).toBe("");
  });

  it("切换行跳转闪分割线本身，气泡面板不闪", () => {
    const { round, surface, divider } = makeRound(true);
    const { result } = renderHook(() => useRoundFlash());

    act(() => result.current(round, "modelSwitch"));
    expect(divider.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(surface.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
  });

  it("同一时刻只闪一处：跳到下一条时先摘掉上一条", () => {
    const first = makeRound();
    const second = makeRound();
    const { result } = renderHook(() => useRoundFlash());

    act(() => result.current(first.round));
    act(() => result.current(second.round));
    expect(first.surface.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    expect(second.surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
  });

  it("对话内查找的一次性跳转与导航共用同一套标记：用户消息段落根闪的也是圆角面板", () => {
    const { bubble, surface } = makeRound();
    bubble.setAttribute(FIND_SEGMENT_ATTR, "u1");
    const clear = markJumpHighlight([bubble]);
    expect(surface.getAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(JUMP_HIGHLIGHT_KIND.SURFACE);
    expect(bubble.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
    clear();
    expect(surface.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
  });
});

describe("jumpHighlight.css 跳转高亮规则", () => {
  const css = readFileSync(resolve("src/features/jump-highlight/jumpHighlight.css"), "utf8")
    // 去掉注释，避免注释被当成选择器的一部分。
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const theme = readFileSync(resolve("src/index.css"), "utf8");
  /** 选择器里含跳转高亮标记的规则（@media 里的嵌套规则也会单独匹配到）。 */
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector.includes(JUMP_HIGHLIGHT_ATTR))
    .map(([, selector, body]) => ({ selector: selector.trim(), body }));
  const keyframes = css.match(/@keyframes sd-jump-highlight-out\s*\{[\s\S]*?\}\s*\}/)?.[0];
  const highlightTexts = [...rules.map(({ body }) => body), keyframes ?? ""];

  it("选择器只认跳转高亮标记，面板淡出用组件写入的时长变量与缓动", () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const { selector } of rules) {
      expect(selector).toContain(`[${JUMP_HIGHLIGHT_ATTR}=`);
      expect(selector).not.toContain("conversation-find");
    }
    const surface = rules.find(({ selector }) => selector === SURFACE);
    expect(surface?.body).toMatch(
      new RegExp(
        `animation:\\s*sd-jump-highlight-out var\\(${JUMP_HIGHLIGHT_DURATION_VAR}\\) ease-in forwards;`,
      ),
    );
  });

  it("背景用 var(--jump-highlight-bg)：淡出关键帧起点与减弱动效时的静态底色", () => {
    expect(keyframes).toBeDefined();
    expect(keyframes).toMatch(/from\s*\{\s*background-color:\s*var\(--jump-highlight-bg\);/);
    const reduced = rules.find(({ body }) => body.includes("animation: none"));
    expect(reduced?.body).toMatch(/background-color:\s*var\(--jump-highlight-bg\);/);
  });

  it("高亮规则里没有 border、outline、box-shadow、渐变或写死的色值", () => {
    const allowed: string[] = [JUMP_HIGHLIGHT_DURATION_VAR, ...Object.values(JUMP_HIGHLIGHT_TOKEN)];
    for (const text of highlightTexts) {
      // border-radius 只是圆角，不画线；其余 border-* 一律不许。
      expect(text).not.toMatch(/\bborder(?!-radius\b)[\w-]*\s*:/);
      expect(text).not.toMatch(/outline|box-shadow|gradient/);
      expect(text).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(text).not.toMatch(/rgba?\(|hsla?\(/);
      for (const [, name] of text.matchAll(/var\((--[\w-]+)/g)) {
        expect(allowed).toContain(name);
      }
    }
  });

  it("token 在亮色（:root）与暗色（.dark）两套主题里都有定义，均由主题主色派生", () => {
    const block = (head: RegExp) => theme.match(new RegExp(`${head.source}\\s*\\{([^}]*)\\}`))?.[1];
    const light = block(/\n:root/);
    const dark = block(/html\[data-theme="dark"\],\s*\n\.dark/);
    for (const body of [light, dark]) {
      expect(body).toBeDefined();
      expect(body).toMatch(
        new RegExp(
          `${TOKEN}:\\s*color-mix\\(in srgb, var\\(--wna-primary\\) \\d+%, var\\(--user-message-bg\\)\\);`,
        ),
      );
    }
  });
});
