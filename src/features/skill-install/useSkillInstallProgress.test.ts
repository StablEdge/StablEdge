// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listenHostEvent = vi.fn();
const warn = vi.fn();

vi.mock("../../platform/listen", () => ({
  listenHostEvent: (...args: unknown[]) => listenHostEvent(...args),
}));
vi.mock("../../platform/log", () => ({ logger: { warn: (...args: unknown[]) => warn(...args) } }));

import { useSkillInstallProgress } from "./useSkillInstallProgress";

type Listener = (event: { payload: unknown }) => void;

describe("useSkillInstallProgress", () => {
  beforeEach(() => {
    listenHostEvent.mockReset();
    warn.mockReset();
  });

  it("记录最近一次进度并在卸载时解除监听", async () => {
    const unlisten = vi.fn();
    let listener: Listener | undefined;
    listenHostEvent.mockImplementation(async (_event: string, callback: Listener) => {
      listener = callback;
      return unlisten;
    });
    const { result, unmount } = renderHook(() => useSkillInstallProgress());
    expect(result.current).toBeNull();

    await waitFor(() => expect(listener).toBeTypeOf("function"));
    const payload = { phase: "verifying", processed: 200, total: 50000 };
    act(() => listener?.({ payload }));
    expect(result.current).toEqual(payload);

    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("订阅失败只记日志，进度保持为空", async () => {
    listenHostEvent.mockRejectedValue(new Error("no host"));
    const { result } = renderHook(() => useSkillInstallProgress());

    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(result.current).toBeNull();
  });
});
