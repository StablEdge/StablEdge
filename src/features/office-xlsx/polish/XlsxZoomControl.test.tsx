import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../platform/os", () => ({ isMacOS: () => os.mac }));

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

  describe("快捷键提示", () => {
    afterEach(() => {
      os.mac = false;
    });

    it("Windows 仍是 Ctrl+Alt 词条", () => {
      render(<XlsxZoomControl zoom={1} onZoom={vi.fn()} />);
      const [out, zoomIn] = screen.getAllByRole("button");
      expect(out.title).not.toMatch(/⌘|outMac/);
      expect(zoomIn.title).not.toMatch(/⌘|inMac/);
    });

    it("macOS 换成 ⌘= / ⌘- 词条", () => {
      os.mac = true;
      render(<XlsxZoomControl zoom={1} onZoom={vi.fn()} />);
      const [out, zoomIn] = screen.getAllByRole("button");
      expect(out.title).toMatch(/⌘-|outMac/);
      expect(zoomIn.title).toMatch(/⌘=|inMac/);
      expect(zoomIn.getAttribute("aria-label")).toBe(zoomIn.title);
    });
  });
});
