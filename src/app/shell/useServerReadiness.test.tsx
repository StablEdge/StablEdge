import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Route = () => Promise<unknown>;

const initialize = vi.fn();
const tryRestoreSession = vi.fn();
const routeForStartup = vi.fn();
const recheckUntilReachable = vi.fn();
const authState = {
  isAuthenticated: false,
  loading: false,
  logoutPending: false,
  passwordChangeMode: null as string | null,
  loginStage: "credentials",
  tryRestoreSession,
};

vi.mock("../../api/client", () => ({
  apiClient: { isReady: false, initialize: (route?: Route) => initialize(route) },
}));

vi.mock("../../stores/authStore", () => ({
  useAuthStore: { getState: () => authState },
}));

vi.mock("../../stores/authStoreSupport", () => ({
  CREDENTIALS_IDLE: { loginStage: "credentials" },
}));

vi.mock("./serverRoute", () => ({
  routeForStartup: () => routeForStartup(),
  recheckUntilReachable: (cb: (server: unknown) => void) => recheckUntilReachable(cb),
}));

import { useServerReadiness } from "./useServerReadiness";

const SERVER = { id: "s", label: "S", baseUrl: "https://example.test" };

/** apiClient.initialize 的替身：照真实实现调传进来的 route，返回它选出的服务器。 */
function initializeRunsRoute() {
  initialize.mockImplementation(async (route?: Route) => (route ? route() : null));
}

describe("useServerReadiness", () => {
  beforeEach(() => {
    initialize.mockReset();
    tryRestoreSession.mockReset();
    routeForStartup.mockReset();
    recheckUntilReachable.mockReset();
    recheckUntilReachable.mockReturnValue(() => {});
    Object.assign(authState, { loading: false, loginStage: "credentials" });
  });

  it("stays not-ready until the session restore settles, so the login page never flashes", async () => {
    let finishRestore: (ok: boolean) => void = () => {};
    initializeRunsRoute();
    routeForStartup.mockResolvedValue({ server: SERVER, reachable: true });
    tryRestoreSession.mockReturnValue(new Promise<boolean>((resolve) => (finishRestore = resolve)));

    const { result } = renderHook(() => useServerReadiness(null));
    await act(async () => {});
    expect(tryRestoreSession).toHaveBeenCalledTimes(1);
    expect(result.current.serverReady).toBe(false);

    await act(async () => finishRestore(true));
    expect(result.current.serverReady).toBe(true);
    expect(result.current.serverError).toBe(false);
    expect(recheckUntilReachable).not.toHaveBeenCalled();
  });

  it("reports a server error without attempting a restore only when the registry is empty", async () => {
    initializeRunsRoute();
    routeForStartup.mockResolvedValue({ server: null, reachable: false });
    const { result } = renderHook(() => useServerReadiness(null));
    await act(async () => {});
    expect(result.current.serverReady).toBe(true);
    expect(result.current.serverError).toBe(true);
    expect(tryRestoreSession).not.toHaveBeenCalled();
  });

  it("lets the user through on the fallback server when no server answers, and rechecks in the background", async () => {
    initializeRunsRoute();
    routeForStartup.mockResolvedValue({ server: SERVER, reachable: false });
    tryRestoreSession.mockResolvedValue(false);

    const { result } = renderHook(() => useServerReadiness(null));
    await act(async () => {});
    expect(result.current.serverReady).toBe(true);
    expect(result.current.serverError).toBe(false);
    expect(tryRestoreSession).toHaveBeenCalledTimes(1);
    expect(recheckUntilReachable).toHaveBeenCalledTimes(1);
  });

  it("switches to the reachable server and restores the session again while the login page is idle", async () => {
    initializeRunsRoute();
    routeForStartup.mockResolvedValue({ server: SERVER, reachable: false });
    tryRestoreSession.mockResolvedValue(false);
    renderHook(() => useServerReadiness(null));
    await act(async () => {});

    const reachable = { ...SERVER, baseUrl: "https://second.example.test" };
    const onReachable = recheckUntilReachable.mock.calls[0][0] as (server: unknown) => void;
    await act(async () => onReachable(reachable));

    const switchRoute = initialize.mock.calls[1][0] as Route;
    expect(await switchRoute()).toBe(reachable);
    expect(tryRestoreSession).toHaveBeenCalledTimes(2);
  });

  it("does not restore again when a login is already under way", async () => {
    initializeRunsRoute();
    routeForStartup.mockResolvedValue({ server: SERVER, reachable: false });
    tryRestoreSession.mockResolvedValue(false);
    renderHook(() => useServerReadiness(null));
    await act(async () => {});

    authState.loginStage = "company_selection";
    const onReachable = recheckUntilReachable.mock.calls[0][0] as (server: unknown) => void;
    await act(async () => onReachable(SERVER));

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(tryRestoreSession).toHaveBeenCalledTimes(1);
  });
});
