import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useThemeStore } from "../../stores/themeStore";
import { FOLD_HOVER_GROUP_CLASS, FOLD_PATH_CLASS, FoldSwallowMark } from "./FoldSwallowMark";
import {
  FOLD_BLUE_COLORS,
  FOLD_REST_COLORS,
  FOLD_SWEEP_DURATION_MS,
  FOLD_SWEEP_STEP_MS,
  FOLD_VIEWBOX,
} from "./foldSwallowConstants";

const TIGHT = FOLD_VIEWBOX.TIGHT;
const PADDED = FOLD_VIEWBOX.PADDED;

/** 落地说明第 3 节的 12 条 path：[块, 列号 c, d]；l/m/d 对应 left/crease/right。 */
const SPEC_PATHS: ReadonlyArray<[string, number, string]> = [
  ["left", 0, "M0 3h1v1h-1z"],
  ["left", 1, "M1 3h1v2h-1z"],
  ["left", 2, "M2 1h1v3h-1z"],
  ["crease", 2, "M2 4h1v1h-1z"],
  ["left", 3, "M3 1h1v2h-1z"],
  ["crease", 3, "M3 3h1v3h-1z"],
  ["left", 4, "M4 0h1v1h-1z"],
  ["crease", 4, "M4 1h1v6h-1z"],
  ["crease", 5, "M5 0h1v1h-1z"],
  ["right", 5, "M5 2h1v5h-1z"],
  ["right", 6, "M6 3h1v2h-1zM6 6h1v2h-1z"],
  ["right", 7, "M7 3h1v1h-1zM7 7h1v1h-1z"],
];

function paths(container: HTMLElement): SVGPathElement[] {
  return [...container.querySelectorAll<SVGPathElement>("path")];
}

beforeEach(() => {
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
});

describe("FoldSwallowMark", () => {
  it("节奏取自方案 3：每列 35ms、单列 200ms、CSS ease-out 曲线", () => {
    expect(FOLD_SWEEP_STEP_MS).toBe(35);
    expect(FOLD_SWEEP_DURATION_MS).toBe(200);
    expect(FOLD_PATH_CLASS.split(" ")).toContain("ease-[cubic-bezier(0,0,0.58,1)]");
  });

  it("静止色：浅色主题灰黑、深色主题白灰，system 模式跟系统走", () => {
    const light = render(<FoldSwallowMark size={64} viewBox={TIGHT} />);
    for (const p of paths(light.container)) {
      const part = p.dataset.part as keyof typeof FOLD_BLUE_COLORS;
      expect(p.style.getPropertyValue("--sd-fold-rest")).toBe(FOLD_REST_COLORS.light[part]);
    }
    light.unmount();

    useThemeStore.setState({ mode: "system", systemPrefersDark: true });
    const dark = render(<FoldSwallowMark size={64} viewBox={TIGHT} />);
    for (const p of paths(dark.container)) {
      const part = p.dataset.part as keyof typeof FOLD_BLUE_COLORS;
      expect(p.style.getPropertyValue("--sd-fold-rest")).toBe(FOLD_REST_COLORS.dark[part]);
    }
    expect(FOLD_REST_COLORS).toEqual({
      dark: { left: "#FFFFFF", crease: "#DDE3EC", right: "#AEB7C4" },
      light: { left: "#454C58", crease: "#262A32", right: "#0C0C0C" },
    });
  });

  it("悬停：外层是 group/fold 热区，路径平时取静止色、热区 :hover 时取 D 版蓝，只过渡 fill", () => {
    const { container } = render(<FoldSwallowMark size={20} viewBox={PADDED} />);
    const hit = container.querySelector<HTMLElement>("[data-fold-swallow]");
    expect(hit?.className.split(" ")).toContain(FOLD_HOVER_GROUP_CLASS);
    expect(FOLD_HOVER_GROUP_CLASS).toBe("group/fold");
    for (const p of paths(container)) {
      const classes = p.getAttribute("class")?.split(" ") ?? [];
      expect(classes).toContain("fill-[var(--sd-fold-rest)]");
      expect(classes).toContain("group-hover/fold:fill-[var(--sd-fold-hover)]");
      expect(classes).toContain("transition-[fill]");
      const part = p.dataset.part as keyof typeof FOLD_BLUE_COLORS;
      expect(p.style.getPropertyValue("--sd-fold-hover")).toBe(FOLD_BLUE_COLORS[part]);
    }
    expect(FOLD_BLUE_COLORS).toEqual({ left: "#4DA6FF", crease: "#0077FF", right: "#0055D4" });
  });

  it("从左往右：每条路径的延迟 = 列号 × 35ms，时长 200ms，覆盖 8 列；移入移出共用同一套延迟", () => {
    const { container } = render(<FoldSwallowMark size={20} viewBox={PADDED} />);
    const columns = new Set<number>();
    for (const p of paths(container)) {
      const column = Number(p.dataset.column);
      columns.add(column);
      expect(p.style.transitionDelay).toBe(`${column * 35}ms`);
      expect(p.style.transitionDuration).toBe("200ms");
      // 每条路径只在自己那一列里，延迟与位置一致。
      const xs = [...(p.getAttribute("d") ?? "").matchAll(/M(\d+) /g)].map((m) => Number(m[1]));
      expect(new Set(xs)).toEqual(new Set([column]));
    }
    expect([...columns].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("列号与明暗块划分和落地说明第 3 节的 12 条 path 逐条一致", () => {
    const { container } = render(<FoldSwallowMark size={64} viewBox={TIGHT} />);
    const rendered = paths(container).map((p) => [
      p.dataset.part,
      Number(p.dataset.column),
      p.getAttribute("d"),
    ]);
    expect(rendered).toEqual(SPEC_PATHS);
    // 挑几条单独看：左翼尖在第 0 列、中轴长条在第 4 列、尾尖在第 7 列。
    const byD = (d: string) =>
      paths(container)
        .find((p) => p.getAttribute("d") === d)
        ?.getAttribute("data-column");
    expect(byD("M0 3h1v1h-1z")).toBe("0");
    expect(byD("M4 1h1v6h-1z")).toBe("4");
    expect(byD("M7 3h1v1h-1zM7 7h1v1h-1z")).toBe("7");
  });

  it("画布由 viewBox 参数决定；两种画布都 overflow visible", () => {
    expect(FOLD_VIEWBOX).toEqual({ PADDED: "-1 -1 10 10", TIGHT: "0 0 8 8" });
    const { container } = render(
      <>
        <FoldSwallowMark size={20} viewBox={PADDED} />
        <FoldSwallowMark size={64} viewBox={TIGHT} />
      </>,
    );
    const [padded, tight] = container.querySelectorAll("svg");
    expect(padded?.getAttribute("viewBox")).toBe("-1 -1 10 10");
    expect(tight?.getAttribute("viewBox")).toBe("0 0 8 8");
    for (const svg of [padded, tight]) {
      expect(svg?.getAttribute("class")?.split(" ")).toContain("overflow-visible");
    }
  });

  it("减少动画：带 reduce-motion:transition-none，悬停直接换色", () => {
    const { container } = render(<FoldSwallowMark size={20} viewBox={PADDED} />);
    expect(FOLD_PATH_CLASS.split(" ")).toContain("reduce-motion:transition-none");
    for (const p of paths(container)) {
      expect(p.getAttribute("class")?.split(" ")).toContain("reduce-motion:transition-none");
    }
  });

  it("不出线框：单层填色，无描边 / 阴影 / 滤镜 / 叠层不透明度 / 悬停变形，crispEdges", () => {
    const { container } = render(<FoldSwallowMark size={64} viewBox={TIGHT} label="SE" />);
    const html = container.innerHTML;
    for (const banned of [/stroke/i, /outline/i, /opacity/i, /shadow/i, /filter/i, /mask/i]) {
      expect(html).not.toMatch(banned);
    }
    expect(html).not.toMatch(/scale|translate|transform/i);
    expect(html).not.toMatch(/transition-all|\btransition\b(?!-)/);
    expect(html).not.toMatch(/\bbg-/);
    expect(html).not.toContain("currentColor");
    expect(container.querySelector("svg")?.getAttribute("shape-rendering")).toBe("crispEdges");
    // 每格只画一次：所有路径的矩形互不重叠。
    const cells: string[] = [];
    for (const p of paths(container)) {
      for (const m of (p.getAttribute("d") ?? "").matchAll(/M(\d+) (\d+)h1v(\d+)h-1z/g)) {
        for (let j = 0; j < Number(m[3]); j += 1) cells.push(`${m[1]},${Number(m[2]) + j}`);
      }
    }
    expect(cells.length).toBe(31);
    expect(new Set(cells).size).toBe(31);
  });

  it("size 决定宽高；不传 hitSlop 时外层不加内外边距", () => {
    const { container } = render(<FoldSwallowMark size={64} viewBox={TIGHT} className="mx-auto" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("64");
    expect(svg?.getAttribute("height")).toBe("64");
    const hit = container.querySelector<HTMLElement>("[data-fold-swallow]");
    expect(hit?.getAttribute("style")).toBeNull();
    expect(hit?.className.split(" ")).toContain("mx-auto");
  });
});
