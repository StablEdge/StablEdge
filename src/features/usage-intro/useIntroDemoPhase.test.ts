// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { USAGE_INTRO_DEMO_SKELETON_MS } from "./constants";

vi.mock("./introStore", () => ({
  useIntroStore: vi.fn(),
}));

import { useIntroStore } from "./introStore";
import { useIntroDemoPhase } from "./useIntroDemoPhase";

const useIntroStoreMock = vi.mocked(useIntroStore);

beforeEach(() => {
  vi.useFakeTimers();
  useIntroStoreMock.mockImplementation((selector) =>
    selector({ active: false } as ReturnType<typeof useIntroStore.getState>),
  );
});

describe("useIntroDemoPhase", () => {
  it("active 时先 skeleton，超时后切换 filled", () => {
    useIntroStoreMock.mockImplementation((selector) =>
      selector({ active: true } as ReturnType<typeof useIntroStore.getState>),
    );

    const { result } = renderHook(() => useIntroDemoPhase());
    expect(result.current).toBe("skeleton");

    act(() => {
      vi.advanceTimersByTime(USAGE_INTRO_DEMO_SKELETON_MS);
    });
    expect(result.current).toBe("filled");
  });

  it("active 结束复位为 skeleton", () => {
    useIntroStoreMock.mockImplementation((selector) =>
      selector({ active: true } as ReturnType<typeof useIntroStore.getState>),
    );

    const { result, rerender } = renderHook(() => useIntroDemoPhase());
    act(() => {
      vi.advanceTimersByTime(USAGE_INTRO_DEMO_SKELETON_MS);
    });
    expect(result.current).toBe("filled");

    useIntroStoreMock.mockImplementation((selector) =>
      selector({ active: false } as ReturnType<typeof useIntroStore.getState>),
    );
    rerender();
    expect(result.current).toBe("skeleton");
  });
});
