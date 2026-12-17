import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DocxRun, DocxRunStyle } from "../../../../generated/commands";
import { DocxRunSpan } from "../../ui/DocxRunSpan";
import { underlineDecorationStyle } from "../../ui/docxRenderStyles";

function runOf(style: Partial<DocxRunStyle>): DocxRun {
  return {
    id: "r-1",
    text: "下划线ABC",
    style: {
      bold: false,
      italic: false,
      underline: false,
      fontFamily: "宋体",
      latinFontFamily: null,
      color: "",
      sizeHalfPt: 21,
      ...style,
    } as DocxRunStyle,
  };
}

function spanStyle(run: DocxRun): CSSStyleDeclaration {
  const view = render(<DocxRunSpan run={run} />);
  return (view.container.firstElementChild as HTMLElement).style;
}

describe("下划线类型渲染", () => {
  it("OOXML 线型映射到 CSS 线型", () => {
    expect(
      [
        "single",
        "double",
        "wave",
        "wavyHeavy",
        "wavyDouble",
        "dotted",
        "dottedHeavy",
        "dash",
        "dotDash",
        "dashLongHeavy",
        "thick",
        "words",
      ].map(underlineDecorationStyle),
    ).toEqual([
      "solid",
      "double",
      "wavy",
      "wavy",
      "double",
      "dotted",
      "dotted",
      "dashed",
      "dashed",
      "dashed",
      "solid",
      "solid",
    ]);
    expect(underlineDecorationStyle(null)).toBe("solid");
  });

  it("run 带类型与颜色时输出 text-decoration 线型和颜色", () => {
    const style = spanStyle(
      runOf({ underline: true, underlineStyle: "double", underlineColor: "FF0000" }),
    );
    expect(style.textDecorationLine).toBe("underline");
    expect(style.textDecorationStyle).toBe("double");
    expect(style.textDecorationColor).toBe("rgb(255, 0, 0)");
  });

  it("老模型（无 underlineStyle）仍是实线；无下划线不画线", () => {
    expect(spanStyle(runOf({ underline: true })).textDecorationStyle).toBe("solid");
    expect(spanStyle(runOf({ underline: false })).textDecoration).toBe("none");
  });
});
