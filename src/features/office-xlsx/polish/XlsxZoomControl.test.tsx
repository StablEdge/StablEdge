import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { XlsxZoomControl } from "./XlsxZoomControl";

describe("XlsxZoomControl", () => {
  it("steps, slides and resets through onZoom", () => {
    const onZoom = vi.fn();
    render(<XlsxZoomControl zoom={1.5} onZoom={onZoom} />);
    const buttons = screen.getAllByRole("button");
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    fireEvent.click(buttons[2]);
    fireEvent.change(screen.getByRole("slider"), { target: { value: "0.5" } });
    expect(onZoom.mock.calls.map((c) => c[0])).toEqual([1.25, 1.75, 1, 1]);
  });

  it("disables reset at 100% and zoom out at the minimum", () => {
    const { rerender } = render(<XlsxZoomControl zoom={1} onZoom={vi.fn()} />);
    expect(screen.getAllByRole<HTMLButtonElement>("button")[2].disabled).toBe(true);
    rerender(<XlsxZoomControl zoom={0.1} onZoom={vi.fn()} />);
    expect(screen.getAllByRole<HTMLButtonElement>("button")[0].disabled).toBe(true);
  });
});
