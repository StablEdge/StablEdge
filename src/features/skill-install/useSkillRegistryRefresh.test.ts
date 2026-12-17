// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listenHostEvent = vi.fn();

vi.mock("../../platform/listen", () => ({
  listenHostEvent: (...args: unknown[]) => listenHostEvent(...args),
}));

import { useSkillRegistryRefresh } from "./useSkillRegistryRefresh";

describe("useSkillRegistryRefresh", () => {
  beforeEach(() => {
    listenHostEvent.mockReset();
  });

  it("只在宿主注册表事件后刷新并在卸载时解除监听", async () => {
    const unlisten = vi.fn();
    let listener: (() => void) | undefined;
    listenHostEvent.mockImplementation(async (_event, callback) => {
      listener = callback;
      return unlisten;
    });
    const refresh = vi.fn();
    const { unmount } = renderHook(() => useSkillRegistryRefresh(refresh));

    await waitFor(() => expect(listener).toBeTypeOf("function"));
    act(() => listener?.());
    expect(refresh).toHaveBeenCalledTimes(1);

    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
