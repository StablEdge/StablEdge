import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routeServerOnce = vi.fn();
const fallbackServer = vi.fn();

vi.mock("../../api/auth", () => ({
  routeServerOnce: () => routeServerOnce(),
  fallbackServer: () => fallbackServer(),
}));

vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { recheckUntilReachable, routeForStartup, SERVER_RECHECK_DELAYS_MS } from "./serverRoute";

const ROUTED = { id: "a", label: "A", baseUrl: "https://a.example.test" };
const FALLBACK = { id: "b", label: "B", baseUrl: "https://b.example.test" };

describe("routeForStartup", () => {
  beforeEach(() => {
    routeServerOnce.mockReset();
    fallbackServer.mockReset().mockReturnValue(FALLBACK);
  });

  it("uses the server that answered", async () => {
    routeServerOnce.mockResolvedValue(ROUTED);
    expect(await routeForStartup()).toEqual({ server: ROUTED, reachable: true });
  });

  it("falls back instead of blocking when nothing answers", async () => {
    routeServerOnce.mockResolvedValue(null);
    expect(await routeForStartup()).toEqual({ server: FALLBACK, reachable: false });
  });

  it("treats a thrown probe like no answer", async () => {
    routeServerOnce.mockRejectedValue(new Error("boom"));
    expect(await routeForStartup()).toEqual({ server: FALLBACK, reachable: false });
  });

  it("reports no server only when the registry is empty", async () => {
    routeServerOnce.mockResolvedValue(null);
    fallbackServer.mockReturnValue(null);
    expect(await routeForStartup()).toEqual({ server: null, reachable: false });
  });
});

describe("recheckUntilReachable", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    routeServerOnce.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("backs off through the delays, keeps the last one, and stops after the first success", async () => {
    const failures = SERVER_RECHECK_DELAYS_MS.length + 1;
    let calls = 0;
    routeServerOnce.mockImplementation(async () => (++calls > failures ? ROUTED : null));
    const onReachable = vi.fn();
    recheckUntilReachable(onReachable);

    for (const delay of SERVER_RECHECK_DELAYS_MS) await vi.advanceTimersByTimeAsync(delay);
    expect(routeServerOnce).toHaveBeenCalledTimes(SERVER_RECHECK_DELAYS_MS.length);
    const last = SERVER_RECHECK_DELAYS_MS[SERVER_RECHECK_DELAYS_MS.length - 1];
    await vi.advanceTimersByTimeAsync(last * 2);
    expect(onReachable).toHaveBeenCalledWith(ROUTED);
    expect(onReachable).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(last * 3);
    expect(routeServerOnce).toHaveBeenCalledTimes(failures + 1);
  });

  it("stops probing once cancelled", async () => {
    routeServerOnce.mockResolvedValue(null);
    const cancel = recheckUntilReachable(vi.fn());
    cancel();
    await vi.advanceTimersByTimeAsync(SERVER_RECHECK_DELAYS_MS[0] * 10);
    expect(routeServerOnce).not.toHaveBeenCalled();
  });
});
