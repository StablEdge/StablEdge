import { act, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { LUCIDE_DEFAULT_SIZE, THEMED_ICON_CLASS, THEMED_ICON_VAR } from "./constants";
import { clearThemeIcons, setThemeIcons, type ThemeIconSource } from "./iconRegistry";
import { Loader2, X } from "./registered";

const MASK: ThemeIconSource = { kind: "mask", url: "blob:theme/x" };
const IMAGE: ThemeIconSource = { kind: "image", url: "blob:theme/x-color" };

function themeByName(byName: Record<string, ThemeIconSource>): void {
  act(() => {
    setThemeIcons({ byName, bySlot: {} });
  });
}

function hostOf(container: HTMLElement): HTMLElement {
  const host = container.firstElementChild;
  if (!(host instanceof HTMLElement)) throw new Error("expected an HTML host element");
  return host;
}

afterEach(() => {
  act(() => {
    clearThemeIcons();
  });
});

describe("themedIcon：没有主题图标", () => {
  it("原样渲染 lucide 的 <svg>，props 全部透传", () => {
    const { container } = render(
      <X size={16} strokeWidth={3} className="text-danger" aria-label="close" data-testid="x" />,
    );
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveClass("lucide", "lucide-x", "text-danger");
    expect(svg).toHaveAttribute("width", "16");
    expect(svg).toHaveAttribute("stroke-width", "3");
    expect(svg).toHaveAttribute("aria-label", "close");
    expect(svg).toHaveAttribute("data-testid", "x");
    expect(container.querySelector(`.${THEMED_ICON_CLASS.BASE}`)).toBeNull();
  });

  it("ref 指向 <svg>", () => {
    const ref = createRef<SVGSVGElement>();
    render(<X ref={ref} />);
    expect(ref.current).toBeInstanceOf(SVGSVGElement);
  });

  it("别名图标的类名与 lucide 一致（Loader2 → lucide-loader-circle）", () => {
    const { container } = render(<Loader2 />);
    expect(container.querySelector("svg")).toHaveClass("lucide-loader-circle");
  });
});

describe("themedIcon：mask 模式", () => {
  it("换成同尺寸 <span>，图标地址与颜色走 CSS 变量，类名和 aria 保留", () => {
    themeByName({ X: MASK });
    const { container } = render(
      <X size={16} strokeWidth={3} color="red" className="text-danger" aria-label="close" />,
    );
    expect(container.querySelector("svg")).toBeNull();
    const host = hostOf(container);
    expect(host.tagName).toBe("SPAN");
    expect(host).toHaveClass(
      THEMED_ICON_CLASS.BASE,
      THEMED_ICON_CLASS.MASK,
      THEMED_ICON_CLASS.LUCIDE,
      "lucide-x",
      "text-danger",
    );
    expect(host).toHaveAttribute("aria-label", "close");
    expect(host).not.toHaveAttribute("stroke-width");
    expect(host).not.toHaveAttribute("strokewidth");
    expect(host).not.toHaveAttribute("color");
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.SIZE_W)).toBe("16px");
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.SIZE_H)).toBe("16px");
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.URL)).toBe('url("blob:theme/x")');
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.COLOR)).toBe("red");
  });

  it("没传 size 用 lucide 默认 24；width / height、字符串长度与 style 都生效", () => {
    themeByName({ X: MASK });
    const first = render(<X />);
    const defaultWidth = hostOf(first.container).style.getPropertyValue(THEMED_ICON_VAR.SIZE_W);
    expect(defaultWidth).toBe(`${LUCIDE_DEFAULT_SIZE}px`);
    first.unmount();
    const { container } = render(<X size="1em" height={12} style={{ opacity: 0.5 }} />);
    const host = hostOf(container);
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.SIZE_W)).toBe("1em");
    expect(host.style.getPropertyValue(THEMED_ICON_VAR.SIZE_H)).toBe("12px");
    expect(host.style.opacity).toBe("0.5");
  });

  it("ref 指向替换后的 <span>", () => {
    themeByName({ X: MASK });
    const ref = createRef<SVGSVGElement>();
    render(<X ref={ref} />);
    expect(ref.current as unknown).toBeInstanceOf(HTMLSpanElement);
  });

  it("别名图标替换后仍带原 lucide 类名", () => {
    themeByName({ Loader2: MASK });
    const { container } = render(<Loader2 className="animate-spin" />);
    expect(hostOf(container)).toHaveClass("lucide-loader-circle", "animate-spin");
  });
});

describe("themedIcon：image 模式", () => {
  it("渲染 <img>，alt 取 aria-label，不可拖动", () => {
    themeByName({ X: IMAGE });
    const { container } = render(<X size={20} aria-label="close" />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", IMAGE.url);
    expect(img).toHaveAttribute("alt", "close");
    expect(img).toHaveAttribute("draggable", "false");
    expect(img).toHaveClass(THEMED_ICON_CLASS.BASE, THEMED_ICON_CLASS.IMAGE, "lucide-x");
  });

  it("没有 aria-label 时 alt 为空串（装饰图）", () => {
    themeByName({ X: IMAGE });
    const { container } = render(<X />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
  });
});

describe("themedIcon：切换与拒收", () => {
  it("set / clear 后已挂载的图标跟着重画", () => {
    const { container } = render(<X size={14} />);
    expect(container.querySelector("svg")).not.toBeNull();
    themeByName({ X: MASK });
    expect(container.querySelector("svg")).toBeNull();
    expect(hostOf(container).tagName).toBe("SPAN");
    act(() => {
      clearThemeIcons();
    });
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("不是 blob: 的地址被丢弃，继续渲染原图标", () => {
    themeByName({ X: { kind: "mask", url: "https://example.invalid/x.svg" } });
    const { container } = render(<X />);
    expect(container.querySelector("svg")).toHaveClass("lucide-x");
  });

  it("只换了别的图标名时本图标不受影响", () => {
    themeByName({ Check: MASK });
    const { container } = render(<X />);
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
