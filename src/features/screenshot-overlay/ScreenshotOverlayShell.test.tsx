/**
 * 框选窗口渲染冒烟：握手画帧、拉框认领、完成时先复制后提交、Esc / 右键取消、
 * 别的屏认领后本屏不响应、会话已结束时关窗。平台层、导出与剪贴板都 mock 掉。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

type HostEvent = { kind: string; session_id: string; monitor_index: number };

const host = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  frame: vi.fn(),
  ready: vi.fn(),
  claim: vi.fn(),
  commit: vi.fn(),
  cancel: vi.fn(),
  handler: { current: null as ((event: HostEvent) => void) | null },
}));
const copyPngToClipboard = vi.hoisted(() => vi.fn());
const composeSelectionPng = vi.hoisted(() => vi.fn());
const blobToBytes = vi.hoisted(() => vi.fn());

vi.mock("../../platform/screenshot", () => ({
  isScreenshotOverlayWindow: () => true,
  screenshotOverlayBootstrap: host.bootstrap,
  screenshotOverlayFrame: host.frame,
  screenshotOverlayReady: host.ready,
  screenshotOverlayClaim: host.claim,
  screenshotOverlayCommit: host.commit,
  screenshotOverlayCancel: host.cancel,
  listenScreenshotEvent: (handler: (event: HostEvent) => void) => {
    host.handler.current = handler;
    return Promise.resolve(() => {
      host.handler.current = null;
    });
  },
}));
vi.mock("./clipboard", () => ({ copyPngToClipboard }));
vi.mock("./exportSelection", () => ({ composeSelectionPng, blobToBytes }));
vi.mock("../../platform/log", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { ScreenshotOverlayShell } from "./ScreenshotOverlayShell";

const WIDTH = 200;
const HEIGHT = 100;
const BOOT = {
  session_id: "s1",
  monitor_index: 0,
  monitor_count: 2,
  physical: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
  scale_factor: 1,
};
const PNG = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
const PNG_BYTES = new Uint8Array([1, 2, 3]);

class FakeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

// jsdom 没有 ImageData；整个文件共用，不在 afterEach 里撤（setup 里的其他全局桩也走 stubGlobal）。
vi.stubGlobal("ImageData", FakeImageData);

function fakeContext(): CanvasRenderingContext2D {
  const ctx = {
    putImageData: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

const POINTER = { button: 0, pointerId: 1 };

function dragSelection(from: { x: number; y: number }, to: { x: number; y: number }) {
  const stage = screen.getByTestId("screenshot-stage");
  fireEvent.pointerDown(stage, { ...POINTER, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(stage, { ...POINTER, clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(stage, { ...POINTER, clientX: to.x, clientY: to.y });
}

async function renderReady() {
  render(<ScreenshotOverlayShell />);
  await waitFor(() => expect(host.ready).toHaveBeenCalledTimes(1));
  await screen.findByText("hint.select");
}

beforeEach(() => {
  for (const fn of [host.bootstrap, host.frame, host.ready, host.claim, host.commit, host.cancel]) {
    fn.mockReset();
  }
  host.handler.current = null;
  host.bootstrap.mockResolvedValue(BOOT);
  host.frame.mockResolvedValue(new Uint8Array(WIDTH * HEIGHT * 4));
  host.ready.mockResolvedValue(undefined);
  host.claim.mockResolvedValue(undefined);
  host.commit.mockResolvedValue(undefined);
  host.cancel.mockResolvedValue(undefined);
  copyPngToClipboard.mockReset();
  copyPngToClipboard.mockResolvedValue(true);
  composeSelectionPng.mockReset();
  composeSelectionPng.mockResolvedValue(PNG);
  blobToBytes.mockReset();
  blobToBytes.mockResolvedValue(PNG_BYTES);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ScreenshotOverlayShell", () => {
  it("paints the frozen frame and reports ready", async () => {
    await renderReady();
    expect(host.bootstrap).toHaveBeenCalledTimes(1);
    expect(host.frame).toHaveBeenCalledTimes(1);
    const canvas = screen.getByTestId("screenshot-frame");
    expect(canvas).toHaveAttribute("width", String(WIDTH));
    expect(canvas).toHaveAttribute("height", String(HEIGHT));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("claims once and shows the toolbar after dragging a selection", async () => {
    await renderReady();
    dragSelection({ x: 10, y: 10 }, { x: 60, y: 50 });
    expect(await screen.findByRole("toolbar")).toBeInTheDocument();
    expect(screen.getByText("selection.size")).toBeInTheDocument();
    expect(screen.queryByText("hint.select")).toBeNull();
    // 选区内再按一下（整体移动）不再重复认领。
    dragSelection({ x: 30, y: 30 }, { x: 32, y: 31 });
    expect(host.claim).toHaveBeenCalledTimes(1);
  });

  it("copies to the clipboard before committing the selection", async () => {
    await renderReady();
    dragSelection({ x: 10, y: 10 }, { x: 60, y: 50 });
    fireEvent.click(await screen.findByRole("button", { name: "toolbar.done" }));
    await waitFor(() => expect(host.commit).toHaveBeenCalledTimes(1));
    expect(composeSelectionPng).toHaveBeenCalledTimes(1);
    expect(composeSelectionPng.mock.calls[0][1]).toEqual({ x: 10, y: 10, width: 50, height: 40 });
    expect(copyPngToClipboard).toHaveBeenCalledWith(PNG);
    expect(copyPngToClipboard.mock.invocationCallOrder[0]).toBeLessThan(
      host.commit.mock.invocationCallOrder[0],
    );
    expect(host.commit).toHaveBeenCalledWith(PNG_BYTES);
  });

  it("still commits when copying to the clipboard throws", async () => {
    copyPngToClipboard.mockRejectedValue(new Error("clipboard denied"));
    await renderReady();
    dragSelection({ x: 10, y: 10 }, { x: 60, y: 50 });
    fireEvent.click(await screen.findByRole("button", { name: "toolbar.done" }));
    await waitFor(() => expect(host.commit).toHaveBeenCalledWith(PNG_BYTES));
    expect(screen.queryByText("error.commitFailed")).toBeNull();
  });

  it("cancels on Escape", async () => {
    await renderReady();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(host.cancel).toHaveBeenCalledTimes(1));
  });

  it("clears the selection on the first right click and cancels on the second", async () => {
    await renderReady();
    dragSelection({ x: 10, y: 10 }, { x: 60, y: 50 });
    await screen.findByRole("toolbar");
    const stage = screen.getByTestId("screenshot-stage");
    fireEvent.contextMenu(stage);
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(host.cancel).not.toHaveBeenCalled();
    fireEvent.contextMenu(stage);
    await waitFor(() => expect(host.cancel).toHaveBeenCalledTimes(1));
  });

  it("ignores presses after another monitor claimed the session", async () => {
    await renderReady();
    act(() => {
      host.handler.current?.({ kind: "overlay_active", session_id: "s1", monitor_index: 1 });
    });
    dragSelection({ x: 10, y: 10 }, { x: 60, y: 50 });
    expect(host.claim).not.toHaveBeenCalled();
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("closes the window when the session is already gone", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    host.cancel.mockRejectedValue(
      new CommandError({
        code: ERROR_CODE.SCREENSHOT_SESSION_NOT_FOUND,
        message: "session ended",
        retryable: false,
      }),
    );
    await renderReady();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });
});
