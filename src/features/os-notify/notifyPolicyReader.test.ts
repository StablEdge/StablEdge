import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  listenHostEvent: vi.fn(),
  handler: null as ((event: { payload: unknown }) => void) | null,
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/listen", () => ({ listenHostEvent: mocks.listenHostEvent }));

import { useNotifyPolicyStore } from "./notifyPolicyStore";
import { previewMaxOf, watchNotifyPolicy } from "./notifyPolicyReader";

describe("previewMaxOf (R9 cap parsing)", () => {
  it("treats null, a missing policy and full as no cap", () => {
    expect(previewMaxOf(null)).toBeNull();
    expect(previewMaxOf(undefined)).toBeNull();
    expect(previewMaxOf({ preview_max: null })).toBeNull();
    expect(previewMaxOf({ preview_max: "full" })).toBeNull();
  });

  it("keeps source / none and reads unknown values as none", () => {
    expect(previewMaxOf({ preview_max: "source" })).toBe("source");
    expect(previewMaxOf({ preview_max: "none" })).toBe("none");
    expect(previewMaxOf({ preview_max: "bogus" as never })).toBe("none");
  });
});

describe("watchNotifyPolicy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotifyPolicyStore.getState().reset();
    mocks.listenHostEvent.mockImplementation((_name: string, handler: typeof mocks.handler) => {
      mocks.handler = handler;
      return Promise.resolve(() => undefined);
    });
  });

  it("reads once on start, then follows the change event", async () => {
    mocks.invokeCmd.mockResolvedValue({ preview_max: "source" });
    const off = watchNotifyPolicy();
    expect(mocks.invokeCmd).toHaveBeenCalledWith("notify_policy_get", {});
    await vi.waitFor(() => expect(useNotifyPolicyStore.getState().previewMax).toBe("source"));
    mocks.handler?.({ payload: { preview_max: null } });
    expect(useNotifyPolicyStore.getState().previewMax).toBeNull();
    off();
  });

  it("lets an event that arrives first win over the slower first read", async () => {
    let resolveRead: (value: unknown) => void = () => undefined;
    mocks.invokeCmd.mockReturnValue(new Promise((resolve) => (resolveRead = resolve)));
    const off = watchNotifyPolicy();
    mocks.handler?.({ payload: { preview_max: "none" } });
    resolveRead({ preview_max: "source" });
    await Promise.resolve();
    await Promise.resolve();
    expect(useNotifyPolicyStore.getState().previewMax).toBe("none");
    off();
  });

  it("stays uncapped when the host lacks the command", async () => {
    mocks.invokeCmd.mockRejectedValue(new Error("unknown command"));
    const off = watchNotifyPolicy();
    await Promise.resolve();
    expect(useNotifyPolicyStore.getState().previewMax).toBeNull();
    off();
  });
});
