import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePluginWindowAuthGate } from "./usePluginWindowAuthGate";

const mocks = vi.hoisted(() => ({
  owns: vi.fn(() => true),
  setGate: vi.fn<(signedIn: boolean) => Promise<void>>(),
  warn: vi.fn(),
}));

vi.mock("../../platform/pluginWindows", () => ({
  ownsPluginWindowAuthGate: mocks.owns,
  setPluginWindowAuthGate: mocks.setGate,
}));

vi.mock("../../platform/log", () => ({
  logger: { warn: mocks.warn },
}));

type GateProps = { ready: boolean; signedIn: boolean };

function useGate(props: GateProps): void {
  usePluginWindowAuthGate(props.ready, props.signedIn);
}

function renderGate(initialProps: GateProps) {
  return renderHook(useGate, { initialProps });
}

beforeEach(() => {
  mocks.owns.mockReset().mockReturnValue(true);
  mocks.setGate.mockReset().mockResolvedValue(undefined);
  mocks.warn.mockReset();
});

describe("usePluginWindowAuthGate", () => {
  it("stays silent until the shell is ready", () => {
    const view = renderGate({ ready: false, signedIn: false });
    expect(mocks.setGate).not.toHaveBeenCalled();
    view.rerender({ ready: true, signedIn: false });
    expect(mocks.setGate).toHaveBeenCalledTimes(1);
    expect(mocks.setGate).toHaveBeenCalledWith(false);
  });

  it("closes on the login page and reopens after signing in", () => {
    const view = renderGate({ ready: true, signedIn: true });
    expect(mocks.setGate).toHaveBeenLastCalledWith(true);
    view.rerender({ ready: true, signedIn: false });
    expect(mocks.setGate).toHaveBeenLastCalledWith(false);
    view.rerender({ ready: true, signedIn: true });
    expect(mocks.setGate).toHaveBeenLastCalledWith(true);
    expect(mocks.setGate).toHaveBeenCalledTimes(3);
  });

  it("does not resend while the sign-in state is unchanged", () => {
    const view = renderGate({ ready: true, signedIn: true });
    view.rerender({ ready: true, signedIn: true });
    expect(mocks.setGate).toHaveBeenCalledTimes(1);
  });

  it("does nothing outside the main window", () => {
    mocks.owns.mockReturnValue(false);
    renderGate({ ready: true, signedIn: false });
    expect(mocks.setGate).not.toHaveBeenCalled();
  });

  it("logs instead of throwing when the host rejects the update", async () => {
    mocks.setGate.mockRejectedValueOnce(new Error("denied"));
    renderGate({ ready: true, signedIn: false });
    await vi.waitFor(() => expect(mocks.warn).toHaveBeenCalledTimes(1));
  });
});
