import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT, type AccountScopeChangedEvent } from "../../platform/events";

type Handler = (event: { payload: AccountScopeChangedEvent }) => void;
const listeners = new Map<string, Handler>();

vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: Handler) => {
    listeners.set(name, handler);
    return Promise.resolve(() => listeners.delete(name));
  }),
}));

vi.mock("../../platform/windowIdentity", () => ({
  currentWindowLabel: () => "workspace-1-1",
}));

import { shouldReloadForScopeChange, useAccountScopeFollow } from "./useAccountScopeFollow";

describe("useAccountScopeFollow", () => {
  beforeEach(() => listeners.clear());

  it("reloads only when another window switched the account scope", () => {
    expect(
      shouldReloadForScopeChange({ source_window: "main", revision: 2 }, "workspace-1-1"),
    ).toBe(true);
    expect(
      shouldReloadForScopeChange({ source_window: "workspace-1-1", revision: 2 }, "workspace-1-1"),
    ).toBe(false);
  });

  it("reloads the window when the host announces a foreign scope change", () => {
    const reload = vi.fn();
    renderHook(() => useAccountScopeFollow(reload));
    const handler = listeners.get(EVENT.HOST.ACCOUNT_SCOPE_CHANGED);
    expect(handler).toBeDefined();

    handler!({ payload: { source_window: "workspace-1-1", revision: 3 } });
    expect(reload).not.toHaveBeenCalled();

    handler!({ payload: { source_window: "main", revision: 4 } });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
