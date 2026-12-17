/**
 * 卡片网格入场动效（`index.css` 的 `sd-card-stagger`，Q393）按 unslop 规则锁定：
 * 一种缓动、300～400ms、上浮 6～8px、只动 opacity / transform、错开 40～60ms 且最多 6 项，
 * prefers-reduced-motion 下关闭。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../../index.css", import.meta.url)), "utf8");
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function rules(selector: RegExp): string[] {
  const out: string[] = [];
  const re = new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`, "g");
  for (const match of CSS.matchAll(re)) out.push(match[1]);
  return out;
}

function ms(body: string, prop: string): number {
  const m = new RegExp(`${prop}:\\s*(\\d+)ms`).exec(body);
  if (!m) throw new Error(`${prop} not found in ${body}`);
  return Number(m[1]);
}

describe("sd-card-stagger", () => {
  const [base] = rules(/\n\.sd-card-stagger > \*/);
  const children = [...CSS.matchAll(/\.sd-card-stagger > :nth-child\((\d+)\)\s*\{([^}]*)\}/g)];

  it("一种缓动、300～400ms、backwards 填充", () => {
    expect(base).toContain(`sd-card-enter 360ms ${EASE} backwards`);
    const duration = Number(/sd-card-enter (\d+)ms/.exec(base)?.[1]);
    expect(duration).toBeGreaterThanOrEqual(300);
    expect(duration).toBeLessThanOrEqual(400);
  });

  it("关键帧只动 opacity / transform，上浮 6～8px", () => {
    const frame = /@keyframes sd-card-enter\s*\{\s*from\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? "";
    const props = [...frame.matchAll(/([a-z-]+):/g)].map((m) => m[1]);
    expect(props.sort()).toEqual(["opacity", "transform"]);
    const lift = Number(/translateY\((\d+)px\)/.exec(frame)?.[1]);
    expect(lift).toBeGreaterThanOrEqual(6);
    expect(lift).toBeLessThanOrEqual(8);
  });

  it("错开 40～60ms，最多 6 项，之后不再增加延迟", () => {
    const delays = children.map((m) => ms(m[2], "animation-delay"));
    expect(children.map((m) => Number(m[1]))).toEqual(delays.map((_, i) => i + 1));
    const rest = ms(base, "animation-delay");
    const all = [...delays, rest];
    expect(all).toHaveLength(6);
    expect(all[0]).toBe(0);
    for (let i = 1; i < all.length; i += 1) {
      const step = all[i] - all[i - 1];
      expect(step).toBeGreaterThanOrEqual(40);
      expect(step).toBeLessThanOrEqual(60);
    }
  });

  it("prefers-reduced-motion 下关闭", () => {
    expect(CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*:where\(html:not\(\[data-motion-forced\]\)\) \.sd-card-stagger > \*\s*\{\s*animation: none;/,
    );
  });
});
