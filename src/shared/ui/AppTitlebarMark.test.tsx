import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useThemeStore } from "../../stores/themeStore";
import { AppTitlebarMark } from "./AppTitlebarMark";

/** 原单色燕子（T1）的路径，用作像素形状基准；它写在 `0 0 10 10` 画布上，坐标比现在多 1。 */
const LEGACY_MARK_PATH =
  "M5 1h2v1h-2zM3 2h3v1h-3zM3 3h4v1h-4zM1 4h8v1h-8zM2 5h6v1h-6zM4 6h3v1h-3zM5 7h3v1h-3zM7 8h2v1h-2z";

/** 把 `Mx yhWvHh-Wz` 形式的整格矩形路径展开成 "x,y" 格子列表；`offset` 是旧画布留边的格数。 */
function pathCells(d: string, offset = 0): string[] {
  const cells: string[] = [];
  const re = /M(\d+) (\d+)h(\d+)v(\d+)h-(\d+)z/g;
  let consumed = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    const [, x, y, w, h, back] = m.map(Number);
    expect(back).toBe(w);
    for (let j = 0; j < h; j += 1) {
      for (let i = 0; i < w; i += 1) cells.push(`${x + i - offset},${y + j - offset}`);
    }
    consumed += m[0].length;
  }
  expect(consumed).toBe(d.length);
  return cells;
}

/** 按折纸块汇总格子（同一块可能分在多列多条路径里）。 */
function partCells(container: HTMLElement): Record<string, string[]> {
  const out: Record<string, string[]> = { left: [], crease: [], right: [] };
  for (const p of container.querySelectorAll("path")) {
    out[p.getAttribute("data-part") ?? ""]?.push(...pathCells(p.getAttribute("d") ?? ""));
  }
  return out;
}

beforeEach(() => {
  useThemeStore.setState({ mode: "light", systemPrefersDark: false });
});

describe("AppTitlebarMark", () => {
  it("四周留一格的 10×10 画布、整数 20px、crispEdges、overflow visible、无 transform；className 透传到热区外层，不带主题色类", () => {
    const { container } = render(<AppTitlebarMark className="shrink-0" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("-1 -1 10 10");
    expect(svg?.getAttribute("class")?.split(" ")).toContain("overflow-visible");
    expect(svg?.getAttribute("width")).toBe("20");
    expect(svg?.getAttribute("height")).toBe("20");
    expect(svg?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg?.getAttribute("transform")).toBeNull();
    const hit = svg?.parentElement;
    expect(hit?.className.split(" ")).toContain("shrink-0");
    expect(container.innerHTML).not.toContain("dark:");
  });

  it("悬停热区 28px：四周各多 4px，并用负外边距抵消，不占标题栏布局；不挡拖窗", () => {
    const { container } = render(<AppTitlebarMark />);
    const hit = container.querySelector<HTMLElement>("[data-fold-swallow]");
    expect(hit?.style.padding).toBe("4px");
    expect(hit?.style.margin).toBe("-4px");
    expect(hit?.className).not.toContain("pointer-events-none");
    expect(hit?.getAttribute("data-window-control")).toBeNull();
  });

  it("平时黑白灰随主题、悬停 D 版三色蓝，不用 currentColor，也不写 fill 属性", () => {
    const restOf = (container: HTMLElement) =>
      ["left", "crease", "right"].map((part) =>
        container
          .querySelector<SVGPathElement>(`path[data-part="${part}"]`)
          ?.style.getPropertyValue("--sd-fold-rest"),
      );
    const light = render(<AppTitlebarMark />);
    expect(restOf(light.container)).toEqual(["#454C58", "#262A32", "#0C0C0C"]);
    light.unmount();

    useThemeStore.setState({ mode: "dark" });
    const dark = render(<AppTitlebarMark />);
    expect(restOf(dark.container)).toEqual(["#FFFFFF", "#DDE3EC", "#AEB7C4"]);
    const hover = ["left", "crease", "right"].map((part) =>
      dark.container
        .querySelector<SVGPathElement>(`path[data-part="${part}"]`)
        ?.style.getPropertyValue("--sd-fold-hover"),
    );
    expect(hover).toEqual(["#4DA6FF", "#0077FF", "#0055D4"]);
    expect(dark.container.innerHTML).not.toContain("currentColor");
    for (const p of dark.container.querySelectorAll("path")) {
      expect(p.getAttribute("fill")).toBeNull();
    }
  });

  it("三块格子互不重叠，并集与原单色燕子逐格一致", () => {
    const { container } = render(<AppTitlebarMark />);
    const parts = partCells(container);
    const all = [...parts.left, ...parts.crease, ...parts.right];
    expect(new Set(all).size).toBe(all.length);
    const legacy = pathCells(LEGACY_MARK_PATH, 1);
    expect(all.length).toBe(31);
    expect(legacy.length).toBe(31);
    expect([...all].sort()).toEqual([...legacy].sort());
    // 关键格：左翼尖是左半边、中轴是折痕、尾尖是右半边。
    expect(parts.left).toContain("0,3");
    expect(parts.crease).toContain("4,6");
    expect(parts.right).toContain("7,7");
    // 与原 D 版三条路径（旧画布坐标）逐格一致。
    expect([...parts.left].sort()).toEqual(
      pathCells("M5 1h1v1h-1zM3 2h2v1h-2zM3 3h2v1h-2zM1 4h3v1h-3zM2 5h1v1h-1z", 1).sort(),
    );
    expect([...parts.right].sort()).toEqual(
      pathCells(
        "M6 3h1v1h-1zM6 4h3v1h-3zM6 5h2v1h-2zM6 6h1v1h-1zM6 7h2v1h-2zM7 8h2v1h-2z",
        1,
      ).sort(),
    );
  });

  it("不传 label 时按装饰处理，传了则作为带名字的图片", () => {
    const { container, getByRole } = render(
      <>
        <AppTitlebarMark />
        <AppTitlebarMark label="SE" />
      </>,
    );
    const [decorative, named] = container.querySelectorAll("svg");
    expect(decorative?.getAttribute("aria-hidden")).toBe("true");
    expect(decorative?.getAttribute("role")).toBeNull();
    expect(named?.getAttribute("aria-hidden")).toBeNull();
    expect(getByRole("img", { name: "SE" })).toBe(named);
  });
});
