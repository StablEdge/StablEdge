import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { claimMainCloseRequests, useMainCloseFallback } from "./mainCloseFallback";

const invokeCommand = vi.hoisted(() => vi.fn());
type HostListener = (event?: { payload: unknown }) => void;
const listeners = vi.hoisted(() => new Map<string, HostListener>());
const isMain = vi.hoisted(() => ({ value: true }));

vi.mock("../../platform/invoke", () => ({ invokeCommand }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => isMain.value }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: HostListener) => {
    listeners.set(name, handler);
    return Promise.resolve(vi.fn());
  }),
}));

function fireHostClose() {
  act(() => listeners.get(EVENT.HOST.MAIN_CLOSE_REQUESTED)?.());
}

function fireTrayExit(requestId: number) {
  act(() => listeners.get(EVENT.HOST.TRAY_EXIT_REQUESTED)?.({ payload: requestId }));
}

describe("useMainCloseFallback", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    invokeCommand.mockResolvedValue(undefined);
    listeners.clear();
    isMain.value = true;
  });

  it("没有确认框认领时（登录 / 引导页），宿主的关闭请求走 window_close", () => {
    renderHook(() => useMainCloseFallback());
    fireHostClose();
    expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_CLOSE);
  });

  it("主界面已认领时交给确认框，不直接关", () => {
    renderHook(() => useMainCloseFallback());
    const release = claimMainCloseRequests();
    fireHostClose();
    expect(invokeCommand).not.toHaveBeenCalled();
    release();
    release();
    fireHostClose();
    expect(invokeCommand).toHaveBeenCalledTimes(1);
  });

  it("非主窗口不监听", () => {
    isMain.value = false;
    renderHook(() => useMainCloseFallback());
    expect(listeners.has(EVENT.HOST.MAIN_CLOSE_REQUESTED)).toBe(false);
    expect(listeners.has(EVENT.HOST.TRAY_EXIT_REQUESTED)).toBe(false);
  });

  it("托盘「退出」：没有确认框认领时立即回话 exit，认领时交给确认框", () => {
    renderHook(() => useMainCloseFallback());
    fireTrayExit(7);
    expect(invokeCommand).toHaveBeenCalledWith(CMD.WINDOW_TRAY_EXIT_RESPOND, {
      requestId: 7,
      response: "exit",
    });

    invokeCommand.mockClear();
    const release = claimMainCloseRequests();
    fireTrayExit(8);
    expect(invokeCommand).not.toHaveBeenCalled();
    release();
  });
});
