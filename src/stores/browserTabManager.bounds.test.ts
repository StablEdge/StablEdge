import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import type { BrowserEditorTab } from "./editorTabs";
import {
  resetBrowserWebviewSession,
  setBrowserBounds,
  type BrowserTabBounds,
} from "./browserTabManager";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));

const TAB = { id: "browser:bounds-order" } as BrowserEditorTab;

describe("browserTabManager bounds queue", () => {
  beforeEach(() => {
    resetBrowserWebviewSession();
    invokeCmdMock.mockReset();
  });

  it("合并在途更新并保证最后一组 bounds 最后落地", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    invokeCmdMock
      .mockImplementationOnce(() => firstPending)
      .mockImplementation(() => Promise.resolve(undefined));

    const first = bounds(0, 0, 900, 700);
    const middle = bounds(0, 0, 700, 500);
    const latest = bounds(0, 0, 500, 300);
    const tasks = [
      setBrowserBounds(TAB, first),
      setBrowserBounds(TAB, middle),
      setBrowserBounds(TAB, latest),
    ];

    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    releaseFirst?.();
    await Promise.all(tasks);

    expect(invokeCmdMock).toHaveBeenCalledTimes(2);
    expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.BROWSER_TAB_SET_BOUNDS, {
      tabId: "bounds-order",
      bounds: latest,
    });
  });
});

function bounds(x: number, y: number, width: number, height: number): BrowserTabBounds {
  return { x, y, width, height };
}
