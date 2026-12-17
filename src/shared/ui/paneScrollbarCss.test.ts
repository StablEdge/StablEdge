import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PANE_MONACO_CLASS,
  PANE_SCROLLBAR_CSS_VAR,
  PANE_SCROLLBAR_SIZE_PX,
  PANE_SCROLLBAR_THUMB_HOVER_PX,
  PANE_SCROLLBAR_THUMB_PX,
  PANE_SCROLL_CLASS,
  PANE_TERMINAL_CLASS,
} from "./paneScrollbarMetrics";
import { SPLITTER_HIT_AFTER_REM } from "./splitterMetrics";

const PX_PER_REM = 16;
const CSS = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** 最内层的 `选择器 { 声明 }`（@media 等外壳被跳过，只留里面的规则）。 */
function rules(): { selector: string; body: string }[] {
  return [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));
}

function declaredPx(name: string): number[] {
  const pattern = new RegExp(`${name}\\s*:\\s*([\\d.]+)px\\s*;`, "g");
  return [...CSS.matchAll(pattern)].map((m) => Number(m[1]));
}

describe("宽滚动条：index.css 与 paneScrollbarMetrics 一致", () => {
  it.each([
    [PANE_SCROLLBAR_CSS_VAR.SIZE, PANE_SCROLLBAR_SIZE_PX],
    [PANE_SCROLLBAR_CSS_VAR.THUMB, PANE_SCROLLBAR_THUMB_PX],
    [PANE_SCROLLBAR_CSS_VAR.THUMB_HOVER, PANE_SCROLLBAR_THUMB_HOVER_PX],
  ])("%s 只声明一次，值等于常量", (name, px) => {
    expect(declaredPx(name)).toEqual([px]);
  });

  it.each([PANE_SCROLL_CLASS, PANE_MONACO_CLASS, PANE_TERMINAL_CLASS])(
    ".%s 的规则存在，且只用变量、不写死像素",
    (cls) => {
      const own = rules().filter((r) => r.selector.includes(`.${cls}`));
      expect(own.length).toBeGreaterThan(0);
      own.forEach((r) => expect(r.body).not.toMatch(/\d+px/));
    },
  );

  it("原生滚动区：滑块用透明边收窄并居中，悬停时露出粗滑块", () => {
    const thumb = rules().filter((r) =>
      r.selector.includes(`.${PANE_SCROLL_CLASS}::-webkit-scrollbar-thumb`),
    );
    const bodies = thumb.map((r) => r.body).join("\n");
    expect(bodies).toContain(`var(${PANE_SCROLLBAR_CSS_VAR.THUMB})`);
    expect(bodies).toContain(`var(${PANE_SCROLLBAR_CSS_VAR.THUMB_HOVER})`);
    expect(bodies).toContain("background-clip: content-box");
  });

  it("对话区问题导航与分隔条热区错开（inline-gap ≥ 热区厚度）", () => {
    const [gap] = declaredPx("--question-nav-inline-gap");
    expect(gap).toBeGreaterThanOrEqual(SPLITTER_HIT_AFTER_REM * PX_PER_REM);
  });
});
