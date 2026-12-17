import { act, fireEvent, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { useThemeStore } from "../../stores/themeStore";
import { AppTitlebarMark } from "./AppTitlebarMark";
import {
  FOLD_ENTER_ANIMATION_CLASS,
  FOLD_ENTRY_PATH_CLASS,
  FOLD_PATH_CLASS,
  FOLD_REPLAY_A_CLASS,
  FOLD_REPLAY_B_CLASS,
  FoldSwallowMark,
} from "./FoldSwallowMark";
import {
  FOLD_BLUE_COLORS,
  FOLD_ENTRY_WAIT_MS,
  FOLD_REPLAY_DIP_MS,
  FOLD_REPLAY_DURATION_MS,
  FOLD_REST_COLORS,
  FOLD_SWEEP_DURATION_MS,
  FOLD_SWEEP_STEP_MS,
  FOLD_VARIANT,
  FOLD_VIEWBOX,
} from "./foldSwallowConstants";
import { FOLD_LAST_COLUMN } from "./foldSwallowPaths";

const indexCss = readFileSync(join(__dirname, "../../index.css"), "utf8");

function renderEntry() {
  const view = render(
    <FoldSwallowMark size={64} viewBox={FOLD_VIEWBOX.TIGHT} variant={FOLD_VARIANT.ENTRY} />,
  );
  const hit = view.container.querySelector<HTMLElement>("[data-fold-swallow]")!;
  const paths = [...view.container.querySelectorAll<SVGPathElement>("path")];
  const last = paths.filter((p) => p.dataset.column === String(FOLD_LAST_COLUMN));
  return { ...view, hit, paths, last };
}

function classesOf(el: Element): string[] {
  return el.getAttribute("class")?.split(" ") ?? [];
}

/** 最右一列的动画放完（原生事件，从路径冒泡到热区）。 */
function finish(last: SVGPathElement[], type = "animationend") {
  act(() => {
    for (const p of last) p.dispatchEvent(new Event(type, { bubbles: true }));
  });
}

beforeEach(() => {
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
});

describe("FoldSwallowMark entry 变体（新建对话页大燕子）", () => {
  it("节奏：等 200ms、每列 200ms、每列晚 35ms，进入全程 645ms；重播每列 120 + 200 = 320ms，全程 565ms", () => {
    expect(FOLD_VARIANT).toEqual({ HOVER_SWEEP: "hover-sweep", ENTRY: "entry" });
    expect(FOLD_ENTRY_WAIT_MS).toBe(200);
    expect(FOLD_REPLAY_DIP_MS).toBe(120);
    expect(FOLD_REPLAY_DURATION_MS).toBe(320);
    expect(FOLD_LAST_COLUMN).toBe(7);
    const enterTotal =
      FOLD_ENTRY_WAIT_MS + FOLD_LAST_COLUMN * FOLD_SWEEP_STEP_MS + FOLD_SWEEP_DURATION_MS;
    expect(enterTotal).toBe(645);
    expect(FOLD_LAST_COLUMN * FOLD_SWEEP_STEP_MS + FOLD_REPLAY_DURATION_MS).toBe(565);
  });

  it("关键帧在 index.css：进入从 --sd-fold-rest 起；重播 a / b 内容相同，37.5% = 120 / 320 退回黑白灰", () => {
    const body = (name: string) =>
      indexCss.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1]?.trim();
    expect(body("sd-fold-enter")).toMatch(/^from \{\s*fill: var\(--sd-fold-rest\);\s*\}$/);
    const pct = `${(FOLD_REPLAY_DIP_MS / FOLD_REPLAY_DURATION_MS) * 100}%`;
    expect(pct).toBe("37.5%");
    const a = body("sd-fold-replay-a");
    expect(a).toBe(`${pct} {\n    fill: var(--sd-fold-rest);\n  }`);
    expect(body("sd-fold-replay-b")).toBe(a);
  });

  it("进入：基础色是 D 版蓝、不过渡；带进入动画类，延迟 = 200 + 列号 × 35ms，时长 200ms", () => {
    const { hit, paths } = renderEntry();
    expect(hit.dataset.variant).toBe("entry");
    expect(hit.hasAttribute("data-run")).toBe(false);
    expect(paths).toHaveLength(12);
    for (const p of paths) {
      const classes = classesOf(p);
      expect(classes).toEqual(
        expect.arrayContaining([
          ...FOLD_ENTRY_PATH_CLASS.split(" "),
          ...FOLD_ENTER_ANIMATION_CLASS.split(" "),
        ]),
      );
      expect(classes).toContain("fill-[var(--sd-fold-hover)]");
      expect(classes).toContain("[animation-name:sd-fold-enter]");
      expect(classes).toContain("[animation-fill-mode:backwards]");
      expect(classes).toContain("[animation-timing-function:cubic-bezier(0,0,0.58,1)]");
      expect(classes.join(" ")).not.toMatch(
        /transition|group-hover|fill-\[var\(--sd-fold-rest\)\]/,
      );
      const part = p.dataset.part as keyof typeof FOLD_BLUE_COLORS;
      const column = Number(p.dataset.column);
      expect(p.style.getPropertyValue("--sd-fold-hover")).toBe(FOLD_BLUE_COLORS[part]);
      expect(p.style.getPropertyValue("--sd-fold-rest")).toBe(FOLD_REST_COLORS.light[part]);
      expect(p.style.animationDuration).toBe("200ms");
      expect(p.style.animationDelay).toBe(`${200 + column * 35}ms`);
      expect(p.style.transitionDuration).toBe("");
    }
  });

  it("减少动画：路径带 reduce-motion:animate-none（animation: none，直接是蓝色）", () => {
    const { paths } = renderEntry();
    expect(FOLD_ENTRY_PATH_CLASS.split(" ")).toContain("reduce-motion:animate-none");
    for (const p of paths) expect(classesOf(p)).toContain("reduce-motion:animate-none");
  });

  it("进入没播完时移上去不重来；最右一列 animationend 后移入切到重播 a，延迟 = 列号 × 35ms、时长 320ms", () => {
    const { hit, paths, last } = renderEntry();
    fireEvent.mouseEnter(hit);
    expect(hit.hasAttribute("data-run")).toBe(false);
    expect(classesOf(paths[0]!)).toContain("[animation-name:sd-fold-enter]");

    // 别的列先结束不算播完。
    act(() => {
      paths[0]!.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    fireEvent.mouseEnter(hit);
    expect(hit.hasAttribute("data-run")).toBe(false);

    finish(last);
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("a");
    for (const p of paths) {
      const classes = classesOf(p);
      expect(classes).toEqual(expect.arrayContaining(FOLD_REPLAY_A_CLASS.split(" ")));
      // 重播不再走进入动画。
      expect(classes).not.toContain("[animation-name:sd-fold-enter]");
      expect(classes).not.toContain("[animation-fill-mode:backwards]");
      expect(p.style.animationDuration).toBe("320ms");
      expect(p.style.animationDelay).toBe(`${Number(p.dataset.column) * 35}ms`);
    }
  });

  it("重播中再移入不切；播完后移入在 a / b 之间来回换；移开不变", () => {
    const { hit, paths, last } = renderEntry();
    finish(last);
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("a");

    fireEvent.mouseLeave(hit);
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("a");

    finish(last);
    fireEvent.mouseLeave(hit);
    expect(hit.dataset.run).toBe("a");
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("b");
    expect(classesOf(paths[0]!)).toContain("[animation-name:sd-fold-replay-b]");
    expect(FOLD_REPLAY_B_CLASS).toBe("[animation-name:sd-fold-replay-b]");

    finish(last);
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("a");
  });

  it("动画被打断（animationcancel）也算播完，之后移入可以重播", () => {
    const { hit, last } = renderEntry();
    finish(last, "animationcancel");
    fireEvent.mouseEnter(hit);
    expect(hit.dataset.run).toBe("a");
  });

  it("标题栏小燕子不变：默认 hover-sweep，悬停扫色类、没有动画类、移入不加 data-run", () => {
    const { container } = render(<AppTitlebarMark />);
    const hit = container.querySelector<HTMLElement>("[data-fold-swallow]")!;
    expect(hit.dataset.variant).toBe("hover-sweep");
    fireEvent.mouseEnter(hit);
    expect(hit.hasAttribute("data-run")).toBe(false);
    for (const p of container.querySelectorAll("path")) {
      expect(p.getAttribute("class")).toBe(FOLD_PATH_CLASS);
      expect((p as SVGPathElement).style.animationDelay).toBe("");
      expect((p as SVGPathElement).style.animationDuration).toBe("");
    }
  });
});
