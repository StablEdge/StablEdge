import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { windowCandidate } from "../focusTargets";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

import { FocusRegionModal } from "./FocusRegionModal";

const candidate = windowCandidate({
  hwnd: 11,
  title: "WeChat",
  process_name: "Weixin.exe",
  pid: 1,
  width: 800,
  height: 600,
  minimized: false,
});

async function surface() {
  const el = await screen.findByTestId("focus-region-surface");
  el.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 }) as DOMRect;
  return el;
}

function drag(el: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(el, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(el, { pointerId: 1, clientX: to[0], clientY: to[1] });
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockImplementation((cmd: string) =>
    cmd === CMD.FOCUS_PREVIEW
      ? Promise.resolve("data:image/jpeg;base64,AA")
      : Promise.reject(new Error(`unexpected ${cmd}`)),
  );
});

describe("FocusRegionModal", () => {
  it("draws a crop box, then masks, and saves them as proportions", async () => {
    const onSave = vi.fn();
    render(
      <FocusRegionModal candidate={candidate} initial={null} onSave={onSave} onCancel={() => {}} />,
    );
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_PREVIEW, {
      target: candidate.target,
      maxWidth: 1280,
    });
    const el = await surface();
    drag(el, [100, 0], [200, 100]);
    fireEvent.click(screen.getByRole("button", { name: "focus.region.toolMask" }));
    drag(el, [100, 0], [150, 50]);
    drag(el, [160, 60], [161, 61]);
    fireEvent.click(screen.getByRole("button", { name: "focus.region.save" }));

    expect(onSave).toHaveBeenCalledWith({
      crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
      masks: [{ x: 0.5, y: 0, width: 0.25, height: 0.5 }],
    });
  });

  it("removes a mask and clears everything", async () => {
    const onSave = vi.fn();
    const mask = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
    render(
      <FocusRegionModal
        candidate={candidate}
        initial={{ crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, masks: [mask, mask] }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    await surface();
    fireEvent.click(screen.getAllByRole("button", { name: "focus.region.removeMask" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "focus.region.save" }));
    expect(onSave.mock.calls[0][0].masks).toEqual([mask]);

    fireEvent.click(screen.getByRole("button", { name: "focus.region.clearAll" }));
    fireEvent.click(screen.getByRole("button", { name: "focus.region.save" }));
    expect(onSave.mock.calls[1][0]).toEqual({ crop: null, masks: [] });
  });

  it("says so when the frame can't be captured", async () => {
    invokeCmd.mockRejectedValue(new Error("minimized"));
    render(
      <FocusRegionModal
        candidate={candidate}
        initial={null}
        onSave={() => {}}
        onCancel={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByText("focus.region.unavailable")).toBeTruthy());
  });
});
