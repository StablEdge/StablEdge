import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { XlsxFormulaUnderlay } from "../polish/XlsxFormulaUnderlay";
import {
  FormulaColorLayer,
  formulaColorEnabled,
  syncFormulaColorScroll,
} from "./formulaColorLayer";

const underlay = ({ text }: { text: string }) => <XlsxFormulaUnderlay text={text} />;

describe("formulaColorLayer", () => {
  it("只在有彩色字、正在这里编辑、以 = 开头、没在组字时启用", () => {
    expect(formulaColorEnabled(underlay, true, "=A1+B2", false)).toBe(true);
    expect(formulaColorEnabled(undefined, true, "=A1", false)).toBe(false);
    expect(formulaColorEnabled(underlay, false, "=A1", false)).toBe(false);
    expect(formulaColorEnabled(underlay, true, "A1", false)).toBe(false);
    expect(formulaColorEnabled(underlay, true, "=A1", true)).toBe(false);
  });

  it("按引用切段上色，同一引用同色，不接鼠标、读屏忽略", () => {
    const { container } = render(
      <FormulaColorLayer render={underlay} text="=A1+B2*A1" className="absolute" />,
    );
    const layer = container.querySelector("[data-xlsx-formula-color]");
    expect(layer?.getAttribute("aria-hidden")).toBe("true");
    expect(layer?.className).toContain("pointer-events-none");
    expect(layer?.textContent).toBe("=A1+B2*A1");
    const colored = [...container.querySelectorAll("[data-ref-color]")].map((el) => [
      el.textContent,
      el.getAttribute("data-ref-color"),
    ]);
    expect(colored).toEqual([
      ["A1", "0"],
      ["B2", "1"],
      ["A1", "0"],
    ]);
  });

  it("单行时不换行；滚动位置跟着输入框", () => {
    const { container } = render(
      <FormulaColorLayer render={underlay} text="=SUM(A1:A9)" className="absolute" singleLine />,
    );
    expect(container.querySelector(".whitespace-pre.w-max")).not.toBeNull();
    // jsdom 不做布局，滚动位置用普通对象代替
    const input = { scrollLeft: 37, scrollTop: 0 } as HTMLInputElement;
    const layer = { scrollLeft: 0, scrollTop: 0 } as HTMLDivElement;
    syncFormulaColorScroll(input, layer);
    expect(layer.scrollLeft).toBe(37);
    expect(() => syncFormulaColorScroll(null, layer)).not.toThrow();
  });
});
