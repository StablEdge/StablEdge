// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useHoldSidebarFloating,
  useSidebarFloatingOpen,
  useSidebarFloatingStore,
} from "./sidebarFloatingStore";

describe("sidebarFloatingStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSidebarFloatingStore.setState({
      pinned: false,
      railVisible: true,
      hovering: false,
      holds: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the hover drawer after the pointer leaves", () => {
    const { result } = renderHook(() => useSidebarFloatingOpen());
    act(() => useSidebarFloatingStore.getState().hoverEnter());
    expect(result.current).toBe(true);

    act(() => {
      useSidebarFloatingStore.getState().hoverLeave();
      vi.runAllTimers();
    });
    expect(result.current).toBe(false);
  });

  it("keeps the drawer open while a drawer modal is held, even after the pointer leaves", () => {
    const { result } = renderHook(() => useSidebarFloatingOpen());
    act(() => useSidebarFloatingStore.getState().hoverEnter());
    const hold = renderHook(({ active }) => useHoldSidebarFloating(active), {
      initialProps: { active: true },
    });

    act(() => {
      useSidebarFloatingStore.getState().hoverLeave();
      vi.runAllTimers();
    });
    expect(result.current).toBe(true);

    hold.rerender({ active: false });
    expect(result.current).toBe(false);
  });

  it("releases its hold when the holder unmounts", () => {
    const hold = renderHook(() => useHoldSidebarFloating(true));
    expect(useSidebarFloatingStore.getState().holds).toBe(1);
    hold.unmount();
    expect(useSidebarFloatingStore.getState().holds).toBe(0);
  });
});
