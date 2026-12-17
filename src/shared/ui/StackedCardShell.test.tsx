import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  STACKED_CARD_LAYERS,
  STACKED_CONTENT_DEFAULT_CLASS,
  STACKED_LAYER_DEFAULT_TONE_CLASS,
  StackedCardShell,
} from "./StackedCardShell";

describe("StackedCardShell", () => {
  it("默认在卡片下方垫上堆叠层", () => {
    render(
      <StackedCardShell>
        <div>card</div>
      </StackedCardShell>,
    );
    expect(screen.getByText("card")).toBeInTheDocument();
    expect(screen.getAllByTestId("stacked-card-layer")).toHaveLength(STACKED_CARD_LAYERS);
  });

  it("stacked=false 时只剩卡片本身", () => {
    render(
      <StackedCardShell stacked={false}>
        <div>card</div>
      </StackedCardShell>,
    );
    expect(screen.queryByTestId("stacked-card-layer")).toBeNull();
  });

  it("层的底色缺省是中性灰，可以换成调用方给的语义 token", () => {
    const { rerender } = render(
      <StackedCardShell>
        <div>card</div>
      </StackedCardShell>,
    );
    for (const layer of screen.getAllByTestId("stacked-card-layer")) {
      expect(layer).toHaveClass(STACKED_LAYER_DEFAULT_TONE_CLASS);
    }

    rerender(
      <StackedCardShell layerToneClass="bg-brand-soft">
        <div>card</div>
      </StackedCardShell>,
    );
    for (const layer of screen.getAllByTestId("stacked-card-layer")) {
      expect(layer).toHaveClass("bg-brand-soft");
      expect(layer).not.toHaveClass(STACKED_LAYER_DEFAULT_TONE_CLASS);
    }
  });

  it("主卡片层缺省只有相对定位，可换成调用方给的样式", () => {
    const { rerender } = render(
      <StackedCardShell>
        <div>card</div>
      </StackedCardShell>,
    );
    expect(screen.getByText("card").parentElement?.className).toBe(STACKED_CONTENT_DEFAULT_CLASS);

    rerender(
      <StackedCardShell contentClassName="relative grid">
        <div>card</div>
      </StackedCardShell>,
    );
    expect(screen.getByText("card").parentElement?.className).toBe("relative grid");
  });
});
