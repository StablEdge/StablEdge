import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  onFocusChanged: vi.fn(),
  isFocused: vi.fn(),
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: mocks.onFocusChanged,
    isFocused: mocks.isFocused,
  }),
}));

import { subscribeWindowFocus } from "./windowFocus";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onFocusChanged.mockResolvedValue(mocks.unlisten);
  mocks.isFocused.mockResolvedValue(false);
});

describe("subscribeWindowFocus", () => {
  it("先回调当前焦点，再转发原生焦点变化，并可释放", async () => {
    const listener = vi.fn();
    const unlisten = await subscribeWindowFocus(listener);
    expect(listener).toHaveBeenLastCalledWith(false);

    const handler = mocks.onFocusChanged.mock.calls[0][0] as (e: { payload: boolean }) => void;
    handler({ payload: true });
    expect(listener).toHaveBeenLastCalledWith(true);

    unlisten();
    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });

  it("把订阅时的现状单独交给 onInitial，不混进变化回调", async () => {
    const listener = vi.fn();
    const onInitial = vi.fn();
    await subscribeWindowFocus(listener, onInitial);
    expect(onInitial).toHaveBeenCalledOnce();
    expect(onInitial).toHaveBeenCalledWith(false);
    expect(listener).not.toHaveBeenCalled();

    const handler = mocks.onFocusChanged.mock.calls[0][0] as (e: { payload: boolean }) => void;
    handler({ payload: true });
    expect(listener).toHaveBeenCalledWith(true);
    expect(onInitial).toHaveBeenCalledOnce();
  });

  it("订阅失败时返回空释放函数且不回调", async () => {
    mocks.onFocusChanged.mockRejectedValue(new Error("no tauri"));
    const listener = vi.fn();
    const onInitial = vi.fn();
    const unlisten = await subscribeWindowFocus(listener, onInitial);
    expect(listener).not.toHaveBeenCalled();
    expect(onInitial).not.toHaveBeenCalled();
    expect(() => unlisten()).not.toThrow();
  });
});
