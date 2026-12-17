// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsChangedPayload } from "../../platform/settingsEvents";

const SETTINGS_CHANGED = "settings_changed";

const listenMock = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: SettingsChangedPayload }) => void),
  unlisten: vi.fn(),
  release: null as null | (() => void),
  deferred: false,
}));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((event: string, handler: typeof listenMock.handler) => {
    if (event !== SETTINGS_CHANGED) return Promise.resolve(() => {});
    listenMock.handler = handler;
    if (!listenMock.deferred) return Promise.resolve(listenMock.unlisten);
    return new Promise((resolve) => {
      listenMock.release = () => resolve(listenMock.unlisten);
    });
  }),
}));

import { EVENT } from "../../platform/events";
import {
  SETTINGS_SECTION,
  subscribeSettingsChanged,
  useSettingsChanged,
} from "./useSettingsChanged";

/** 等 `listen` 的 resolve 链走完（退订函数存好）。 */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function fire(section: string): void {
  listenMock.handler?.({ payload: { section, fields: ["x"], initiator: "terminal" } });
}

beforeEach(() => {
  listenMock.handler = null;
  listenMock.release = null;
  listenMock.deferred = false;
  listenMock.unlisten.mockClear();
});

describe("settings_changed 订阅", () => {
  it("事件名登记在 EVENT.HOST（需要重新生成 ipc_constants.ts）", () => {
    expect(EVENT.HOST.SETTINGS_CHANGED).toBe(SETTINGS_CHANGED);
  });

  it("section 命中任意一个才回调，卸载时退订", async () => {
    const onChange = vi.fn();
    const { unmount } = renderHook(() =>
      useSettingsChanged([SETTINGS_SECTION.RUNTIME, SETTINGS_SECTION.SAFETY], onChange),
    );
    await vi.waitFor(() => expect(listenMock.handler).not.toBeNull());
    await flushMicrotasks();
    fire(SETTINGS_SECTION.SAFETY);
    fire(SETTINGS_SECTION.MODELS);
    expect(onChange).toHaveBeenCalledTimes(1);
    unmount();
    expect(listenMock.unlisten).toHaveBeenCalledTimes(1);
    fire(SETTINGS_SECTION.RUNTIME);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("回调换成新函数不重订，调的是最新那个", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ cb }) => useSettingsChanged([SETTINGS_SECTION.RUNTIME], cb),
      {
        initialProps: { cb: first },
      },
    );
    await vi.waitFor(() => expect(listenMock.handler).not.toBeNull());
    rerender({ cb: second });
    fire(SETTINGS_SECTION.RUNTIME);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(listenMock.unlisten).not.toHaveBeenCalled();
  });

  it("listen 还没 resolve 就退订：resolve 后立刻注销，也不再回调", async () => {
    listenMock.deferred = true;
    const onChange = vi.fn();
    const dispose = subscribeSettingsChanged([SETTINGS_SECTION.MODELS], onChange);
    await vi.waitFor(() => expect(listenMock.release).not.toBeNull());
    dispose();
    fire(SETTINGS_SECTION.MODELS);
    expect(onChange).not.toHaveBeenCalled();
    listenMock.release?.();
    await vi.waitFor(() => expect(listenMock.unlisten).toHaveBeenCalledTimes(1));
  });

  it("store 用的订阅把载荷原样交给回调", async () => {
    const onChange = vi.fn();
    const dispose = subscribeSettingsChanged([SETTINGS_SECTION.STORAGE], onChange);
    await vi.waitFor(() => expect(listenMock.handler).not.toBeNull());
    fire(SETTINGS_SECTION.STORAGE);
    expect(onChange).toHaveBeenCalledWith({
      section: SETTINGS_SECTION.STORAGE,
      fields: ["x"],
      initiator: "terminal",
    });
    dispose();
  });
});
