import { render } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";

const cleanup = vi.hoisted(() => vi.fn());
const autoUpdate = vi.hoisted(() => vi.fn(() => cleanup));

vi.mock("@floating-ui/react", async () => {
  const React = await import("react");
  return {
    autoUpdate,
    flip: vi.fn(() => ({})),
    offset: vi.fn(() => ({})),
    shift: vi.fn(() => ({})),
    size: vi.fn(() => ({})),
    useClick: vi.fn(() => ({})),
    useDismiss: vi.fn(() => ({})),
    useInteractions: vi.fn(() => ({
      getFloatingProps: (props = {}) => props,
      getReferenceProps: (props = {}) => props,
    })),
    useRole: vi.fn(() => ({})),
    useFloating: (options: {
      whileElementsMounted?: (
        reference: Element,
        floating: HTMLElement,
        update: () => void,
      ) => void | (() => void);
    }) => {
      const whileElementsMounted = options.whileElementsMounted;
      React.useEffect(() => {
        if (!whileElementsMounted) return;
        return whileElementsMounted(
          document.createElement("button"),
          document.createElement("div"),
          vi.fn(),
        );
      }, [whileElementsMounted]);
      return {
        context: {},
        refs: {
          setPositionReference: vi.fn(),
          setReference: vi.fn(),
          setFloating: vi.fn(),
        },
        floatingStyles: {},
        placement: "bottom-start",
      };
    },
  };
});

import { useOverlayPosition } from "./useOverlayPosition";

function Harness({ open }: { open: boolean }) {
  useOverlayPosition({ open, onOpenChange: vi.fn() });
  useEffect(() => undefined, []);
  return null;
}

describe("overlay autoUpdate lifecycle", () => {
  it("只在 open 时注册，并在关闭时执行清理", () => {
    const view = render(<Harness open={false} />);
    expect(autoUpdate).not.toHaveBeenCalled();

    view.rerender(<Harness open />);
    expect(autoUpdate).toHaveBeenCalledOnce();
    expect(cleanup).not.toHaveBeenCalled();

    view.rerender(<Harness open={false} />);
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
