import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hide = vi.hoisted(() => vi.fn(() => ({ name: "hide", fn: () => ({}) })));
const floatingState = vi.hoisted(() => ({ referenceHidden: false }));

vi.mock("@floating-ui/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@floating-ui/react")>();
  return {
    ...actual,
    hide,
    useFloating: (options: Parameters<typeof actual.useFloating>[0]) => {
      const result = actual.useFloating(options);
      return {
        ...result,
        middlewareData: {
          ...result.middlewareData,
          hide: { referenceHidden: floatingState.referenceHidden },
        },
      };
    },
  };
});

import { OverlayShell } from "./OverlayShell";

function Harness({ hideWhenDetached }: { hideWhenDetached?: boolean }) {
  return (
    <OverlayShell
      open
      onOpenChange={() => undefined}
      role="dialog"
      hideWhenDetached={hideWhenDetached}
      trigger={({ ref, getReferenceProps }) => (
        <button type="button" ref={ref} {...getReferenceProps()}>
          anchor
        </button>
      )}
    >
      <span>panel</span>
    </OverlayShell>
  );
}

function panel(): HTMLElement {
  const element = screen.getByText("panel").closest<HTMLElement>("[role='dialog']");
  if (!element) throw new Error("panel not rendered");
  return element;
}

describe("OverlayShell hideWhenDetached", () => {
  beforeEach(() => {
    hide.mockClear();
    floatingState.referenceHidden = false;
  });

  it("默认不挂 hide 中间件，trigger 被裁掉也照常显示", () => {
    floatingState.referenceHidden = true;
    render(<Harness />);
    expect(hide).not.toHaveBeenCalled();
    expect(panel().style.visibility).toBe("");
  });

  it("开启后挂 hide 中间件；trigger 可见时面板可见", () => {
    render(<Harness hideWhenDetached />);
    expect(hide).toHaveBeenCalledWith({ strategy: "referenceHidden" });
    expect(panel().style.visibility).toBe("");
  });

  it("开启后 trigger 被裁掉：面板隐藏且不接收指针", () => {
    floatingState.referenceHidden = true;
    render(<Harness hideWhenDetached />);
    expect(panel().style.visibility).toBe("hidden");
    expect(panel().style.pointerEvents).toBe("none");
  });
});
