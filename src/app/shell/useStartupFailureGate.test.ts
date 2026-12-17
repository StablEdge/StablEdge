// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ERROR_CODE } from "../../platform/errorCodes";
import { useStartupFailureGate } from "./useStartupFailureGate";

const mocks = vi.hoisted(() => ({
  getStartupFailure: vi.fn(),
}));

vi.mock("../../api/diagnostics", () => ({
  getStartupFailure: mocks.getStartupFailure,
}));

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));

describe("useStartupFailureGate", () => {
  beforeEach(() => {
    mocks.getStartupFailure.mockReset();
  });

  it("enters healthy state only after the host explicitly reports no failure", async () => {
    mocks.getStartupFailure.mockResolvedValue(null);
    const { result } = renderHook(() => useStartupFailureGate());
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toBeNull());
  });

  it("keeps startup fail-closed when the probe IPC fails", async () => {
    mocks.getStartupFailure.mockRejectedValue(new Error("ipc unavailable"));
    const { result } = renderHook(() => useStartupFailureGate());
    await waitFor(() =>
      expect(result.current).toMatchObject({
        code: ERROR_CODE.DIAGNOSTICS_OP_FAILED,
        tier: "fatal",
      }),
    );
  });
});
