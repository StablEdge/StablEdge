import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const typing = vi.hoisted(() => ({
  state: { text: "", prefixLength: 0, typing: false },
  lastArgs: [] as unknown[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../features/side-ask/sideAsk", () => ({ useIsSideAskThread: () => false }));
vi.mock("./useTypewriterHeadline", () => ({
  useTypewriterHeadline: (...args: unknown[]) => {
    typing.lastArgs = args;
    return typing.state;
  },
}));

import { ChatEmptyState } from "./ChatEmptyState";
import {
  FOLD_EMPTY_STATE_GAP_PX,
  FOLD_EMPTY_STATE_SHOW_DIVIDER,
  FOLD_EMPTY_STATE_SIZE_PX,
} from "../../shared/ui/foldSwallowConstants";

/** 整句 = 两个 i18n key 原样拼起来（t 被替换成返回 key）。 */
const FULL = "empty.headlinePrefixempty.headlineSuffix";

beforeEach(() => {
  typing.state = { text: FULL, prefixLength: "empty.headlinePrefix".length, typing: false };
});

function parts(container: HTMLElement) {
  const row = container.querySelector<HTMLElement>("[data-empty-state-row]");
  const mark = container.querySelector<HTMLElement>("[data-fold-swallow]");
  return {
    row,
    mark,
    slot: mark?.parentElement ?? null,
    divider: container.querySelector<SVGSVGElement>("[data-empty-state-divider]"),
    words: container.querySelector<HTMLElement>("[data-empty-state-words]"),
    ghost: container.querySelector<HTMLElement>("[data-headline-ghost]"),
  };
}

describe("ChatEmptyState", () => {
  it("欢迎语旁边是 64px、不留边的折纸燕子，不再是蓝色圆球；整块按装饰处理，鼠标是箭头", () => {
    const { container } = render(<ChatEmptyState />);
    expect(container.querySelector(".sd-siri-orb")).toBeNull();
    expect(container.querySelector(".sd-siri-orb__visual")).toBeNull();
    const { mark, slot } = parts(container);
    expect(mark).not.toBeNull();
    // 落地说明 6.3：大燕子用 entry 变体（进入走一遍渐变后保持蓝色，悬停重播）。
    expect(mark?.dataset.variant).toBe("entry");
    const svg = mark?.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("64");
    expect(svg?.getAttribute("height")).toBe("64");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 8 8");
    expect(svg?.getAttribute("class")?.split(" ")).toContain("overflow-visible");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.getAttribute("role")).toBeNull();
    expect(slot?.getAttribute("aria-hidden")).toBe("true");
    expect(slot?.className.split(" ")).toContain("cursor-default");
    expect(slot?.className).not.toContain("cursor-pointer");
    // 燕子挪到左边不再多占高度：按落地说明 6.1 去掉「≤440px 隐藏」。
    expect(container.innerHTML).not.toContain("max-height:440px");
    // 燕子在欢迎语之前。
    const heading = container.querySelector("h1");
    expect(heading).not.toBeNull();
    expect(
      slot && heading && slot.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("横排：燕子、竖线、文字块依次排在一行，上下居中、间距 24px，整组左右居中", () => {
    expect(FOLD_EMPTY_STATE_SHOW_DIVIDER).toBe(true);
    const { container } = render(<ChatEmptyState />);
    const { row, slot, divider, words } = parts(container);
    expect(row?.className.split(" ")).toEqual(
      expect.arrayContaining(["flex", "items-center", "max-w-full"]),
    );
    // 间距固定 24px，不用会跟着用户字号变的 rem 类。
    expect(FOLD_EMPTY_STATE_GAP_PX).toBe(24);
    expect(row?.style.gap).toBe(`${FOLD_EMPTY_STATE_GAP_PX}px`);
    expect(row?.className).not.toMatch(/\bgap-/);
    expect(row?.className).not.toContain("flex-col");
    expect([...(row?.children ?? [])]).toEqual([slot, divider, words]);
    expect(row?.parentElement?.className.split(" ")).toEqual(
      expect.arrayContaining(["flex", "items-center", "justify-center"]),
    );
  });

  it("竖线：内联 svg 单个 1×64 rect（与燕子同高）、crispEdges、分隔线语义色 fill、不缩小、不进读屏", () => {
    const { container } = render(<ChatEmptyState />);
    const { divider } = parts(container);
    // 和燕子同一套画法：svg + crispEdges + 单个 rect，不用边框、不用 w-px + 底色（125%/150% 下会出浅色半列）。
    expect(divider?.tagName.toLowerCase()).toBe("svg");
    const svgClass = divider?.getAttribute("class") ?? "";
    expect(svgClass.split(" ")).toEqual(expect.arrayContaining(["block", "shrink-0"]));
    expect(svgClass).not.toMatch(/\bbg-|\bborder-|\bw-px\b/);
    expect(divider?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(divider?.getAttribute("width")).toBe("1");
    expect(divider?.getAttribute("height")).toBe(String(FOLD_EMPTY_STATE_SIZE_PX));
    expect(FOLD_EMPTY_STATE_SIZE_PX).toBe(64);
    expect(divider?.getAttribute("viewBox")).toBe("0 0 1 64");
    expect(divider?.getAttribute("aria-hidden")).toBe("true");
    const rects = divider?.querySelectorAll("rect") ?? [];
    expect(rects).toHaveLength(1);
    const rect = rects[0];
    expect(rect?.getAttribute("width")).toBe("1");
    expect(rect?.getAttribute("height")).toBe("64");
    // 颜色只走 line 语义 token：fill-line 类，不写裸色值、不写 fill 属性、不写 dark: 配对。
    expect(rect?.getAttribute("class")).toBe("fill-line");
    expect(rect?.hasAttribute("fill")).toBe(false);
    expect(divider?.outerHTML).not.toMatch(/dark:|#[0-9a-f]{3,6}\b|stroke/i);
  });

  it("关掉竖线：只剩燕子和文字块，间距仍是一个 FOLD_EMPTY_STATE_GAP_PX（24px），不会变成 48px", () => {
    const { container } = render(<ChatEmptyState showDivider={false} />);
    const { row, slot, divider, words } = parts(container);
    expect(divider).toBeNull();
    expect([...(row?.children ?? [])]).toEqual([slot, words]);
    expect(row?.style.gap).toBe(`${FOLD_EMPTY_STATE_GAP_PX}px`);
    expect(slot?.className).not.toMatch(/\b(m[rx]?|p[rx]?)-/);
    expect(words?.className).not.toMatch(/\b(m[lx]?|p[lx]?)-/);
  });

  it("文字块左对齐、min-w-0 可换行；燕子 shrink-0 不缩小；字号字重颜色和行距不变", () => {
    const { container } = render(<ChatEmptyState />);
    const { slot, words } = parts(container);
    expect(words?.className.split(" ")).toEqual(
      expect.arrayContaining(["min-w-0", "text-left", "space-y-2", "select-none"]),
    );
    expect(words?.className).not.toContain("text-center");
    expect(slot?.className.split(" ")).toContain("shrink-0");
    expect(container.querySelector("h1")?.className).toBe("text-title font-medium text-fg");
    expect(container.querySelector("p")?.className.split(" ")).toEqual(
      expect.arrayContaining(["text-title", "font-medium"]),
    );
  });

  it("打字中：整句占位层不可见、aria-hidden，与正在打的字叠在同一格；读屏只读一遍", () => {
    typing.state = {
      text: "empty.head",
      prefixLength: "empty.headlinePrefix".length,
      typing: true,
    };
    const { container } = render(<ChatEmptyState />);
    const { ghost } = parts(container);
    expect(ghost?.getAttribute("aria-hidden")).toBe("true");
    expect(ghost?.className.split(" ")).toEqual(
      expect.arrayContaining(["invisible", "col-start-1", "row-start-1"]),
    );
    expect(ghost?.textContent).toBe(FULL);
    const line = ghost?.parentElement;
    expect(line?.className.split(" ")).toContain("grid");
    const typed = [...(line?.children ?? [])].find((el) => el !== ghost) as HTMLElement;
    expect(typed.className.split(" ")).toEqual(
      expect.arrayContaining(["col-start-1", "row-start-1"]),
    );
    expect(typed.textContent).toBe("empty.head");
    // 光标还在打字时显示，且不进读屏。
    expect(typed.querySelector(".animate-pulse")?.getAttribute("aria-hidden")).toBe("true");
    // 读屏可见文本：去掉 aria-hidden 子树后，整句只出现一次（此刻是已打出的部分）。
    const clone = line?.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
    expect(clone.textContent).toBe("empty.head");
  });

  it("打完：可见层是整句，占位层仍在且隐藏，读屏只读一遍整句", () => {
    const { container } = render(<ChatEmptyState />);
    const line = parts(container).ghost?.parentElement as HTMLElement;
    const clone = line.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
    expect(clone.textContent).toBe(FULL);
    expect(line.querySelector(".animate-pulse")).toBeNull();
  });

  it("第二行挂载即从头打字（typeOnMount），目标整句、默认标题照旧传入", () => {
    render(<ChatEmptyState />);
    const [target, initial, options] = typing.lastArgs;
    const headline = { prefix: "empty.headlinePrefix", suffix: "empty.headlineSuffix" };
    expect(target).toEqual(headline);
    expect(initial).toEqual(headline);
    expect(options).toEqual({ typeOnMount: true });
  });
});
