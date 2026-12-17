import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { HumanOfficePptxEditor } from "../ui/HumanOfficePptxEditor";
import {
  DEFAULT_SLIDE_HEIGHT_EMU,
  DEFAULT_SLIDE_WIDTH_EMU,
  SLIDE_CANVAS_WIDTH_PX,
} from "../constants";
import type { PptxModel } from "../model/pptxModel";
import { NO_SELECTION } from "../editing/pptxSelection";

const ZOOMED_IN = 3;

function emptyDeck(): PptxModel {
  return {
    slideWidthEmu: DEFAULT_SLIDE_WIDTH_EMU,
    slideHeightEmu: DEFAULT_SLIDE_HEIGHT_EMU,
    slides: [
      {
        index: 0,
        partName: "ppt/slides/slide1.xml",
        graphics: [],
        shapes: [],
        images: [],
        tables: [],
        charts: [],
        background: null,
      },
    ],
    theme: { colors: { dk1: "#000000", lt1: "#ffffff" }, majorLatin: null, minorLatin: null },
  };
}

function renderEditor(zoom: number) {
  render(
    <HumanOfficePptxEditor
      model={emptyDeck()}
      currentSlideIndex={0}
      selection={NO_SELECTION}
      zoom={zoom}
      onSelectSlide={vi.fn()}
      onSelect={vi.fn()}
      onZoomChange={vi.fn()}
      path="D:/deck.pptx"
      workspaceRoot={null}
      onCommitParagraph={vi.fn()}
    />,
  );
  return screen.getByTestId("pptx-canvas");
}

describe("HumanOfficePptxEditor canvas layout", () => {
  it("keeps the zoomed canvas at full size instead of letting flex shrink it", () => {
    const canvas = renderEditor(ZOOMED_IN);
    expect(canvas.style.width).toBe(`${SLIDE_CANVAS_WIDTH_PX * ZOOMED_IN}px`);
    expect(canvas.className).toContain("shrink-0");
  });

  it("lets the wrapper grow with the canvas so overflow stays scrollable on both sides", () => {
    const wrapper = renderEditor(ZOOMED_IN).parentElement;
    expect(wrapper?.className).toContain("w-max");
    expect(wrapper?.className).toContain("min-w-full");
    expect(wrapper?.className).not.toContain("justify-center");
  });
});
