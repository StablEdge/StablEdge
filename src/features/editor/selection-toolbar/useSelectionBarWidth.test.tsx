/**
 * 浮条量宽（11-23 ⑤ 验收返工）：浮条在 OverlayPortal 里，portal 节点晚一拍才建好、浮条比宿主的
 * layout effect 晚挂上；第一次出现就要量到宽度，并且 barRef 照样能拿到元素。
 */
import { useRef, useState } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OverlayPortal } from "../../../shared/ui/overlay";
import { useSelectionBarWidth } from "./useSelectionBarWidth";

const BAR_WIDTH = 200;

let show: (next: boolean) => void = () => undefined;
let readRef: () => HTMLDivElement | null = () => null;

function Harness() {
  const [shown, setShown] = useState(false);
  show = setShown;
  const barRef = useRef<HTMLDivElement>(null);
  readRef = () => barRef.current;
  const { width, barRefCallback } = useSelectionBarWidth(barRef, "k");
  if (!shown) return null;
  return (
    <OverlayPortal>
      <div ref={barRefCallback} data-testid="bar" data-width={width} />
    </OverlayPortal>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(BAR_WIDTH);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("浮条在 portal 里第一次出现就量到宽度，收起再出现也一样", () => {
  render(<Harness />);
  act(() => show(true));
  expect(screen.getByTestId("bar").dataset.width).toBe(String(BAR_WIDTH));
  expect(readRef()).toBe(screen.getByTestId("bar"));

  act(() => show(false));
  expect(readRef()).toBeNull();
  act(() => show(true));
  expect(screen.getByTestId("bar").dataset.width).toBe(String(BAR_WIDTH));
});
