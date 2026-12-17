import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isWindowsHost: vi.fn(() => true),
  subscribeWindowFocus: vi.fn(() => Promise.resolve(() => {})),
  uninstallGuard: vi.fn(),
  installImeReanchorGuard: vi.fn(),
}));
vi.mock("../../platform/hostPlatform", () => ({ isWindowsHost: mocks.isWindowsHost }));
vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: mocks.subscribeWindowFocus,
}));
vi.mock("./imeReanchor", () => ({ installImeReanchorGuard: mocks.installImeReanchorGuard }));

import type { ImeReanchorGuardOptions } from "./imeReanchor";
import { installImeAnchorGuard } from "./index";

beforeEach(() => {
  mocks.isWindowsHost.mockReset().mockReturnValue(true);
  mocks.subscribeWindowFocus.mockClear();
  mocks.installImeReanchorGuard.mockReset().mockReturnValue(mocks.uninstallGuard);
});

function installedOptions(): ImeReanchorGuardOptions {
  const [opts] = mocks.installImeReanchorGuard.mock.calls[0] as [ImeReanchorGuardOptions];
  return opts;
}

describe("installImeAnchorGuard", () => {
  it("非 Windows 宿主不装护栏，返回空卸载函数", () => {
    mocks.isWindowsHost.mockReturnValue(false);
    const uninstall = installImeAnchorGuard();
    expect(mocks.installImeReanchorGuard).not.toHaveBeenCalled();
    expect(() => uninstall()).not.toThrow();
  });

  it("Windows 宿主装上护栏，并把宿主窗口焦点接成兜底来源", () => {
    const uninstall = installImeAnchorGuard();
    expect(mocks.installImeReanchorGuard).toHaveBeenCalledTimes(1);
    expect(uninstall).toBe(mocks.uninstallGuard);
    expect(installedOptions().focusSource).toEqual(expect.any(Function));
  });

  it("订阅时的焦点现状不当成一次获焦：onInitial 不转给护栏的回调", () => {
    installImeAnchorGuard();
    const listener = vi.fn();
    void installedOptions().focusSource?.(listener);
    expect(mocks.subscribeWindowFocus).toHaveBeenCalledTimes(1);
    const [passedListener, onInitial] = mocks.subscribeWindowFocus.mock.calls[0] as unknown as [
      (focused: boolean) => void,
      (focused: boolean) => void,
    ];
    expect(passedListener).toBe(listener);
    expect(onInitial).toEqual(expect.any(Function));
    expect(onInitial).not.toBe(listener);
    onInitial(true);
    expect(listener).not.toHaveBeenCalled();
  });
});
