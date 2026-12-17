import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const sidecarFetch = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../platform/sidecar", () => ({ sidecarFetch }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent: vi.fn() },
}));

import { useModelStore } from "./modelStore";
import {
  moveFallbackModel,
  normalizeFallbackModels,
} from "../features/chat/model-failover/fallbackChain";

/** 按命令名回包：`hosted` 是宿主存的链（`null` = 还没存过），set 原样回收下的链。 */
function hostWith(hosted: string[] | null) {
  invokeCmd.mockImplementation((cmd: string, args?: { models?: string[] }) => {
    if (cmd === CMD.AGENT_FALLBACK_MODELS_GET) return Promise.resolve(hosted);
    if (cmd === CMD.AGENT_FALLBACK_MODELS_SET) return Promise.resolve(args?.models ?? []);
    return Promise.resolve({ data: {} });
  });
}

const setCalls = () =>
  invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_FALLBACK_MODELS_SET);

describe("fallback model chain", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    sidecarFetch.mockReset();
    useModelStore.setState({ fallbackModels: [] });
  });

  it("normalizes, dedupes and caps the chain", () => {
    const many = Array.from({ length: 15 }, (_, i) => `m${i}`);
    expect(normalizeFallbackModels(many)).toHaveLength(10);
    expect(normalizeFallbackModels([" a ", "AUTO", "a", 1, "b"])).toEqual(["a", "b"]);
    expect(normalizeFallbackModels("x")).toEqual([]);
  });

  it("moves an item and ignores out-of-range moves", () => {
    expect(moveFallbackModel(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveFallbackModel(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });

  it("saves the whole chain to the host on change and adopts what the host kept", async () => {
    invokeCmd.mockResolvedValueOnce(["a"]);
    await useModelStore.getState().setFallbackModels(["a", "b", "a"]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_FALLBACK_MODELS_SET, {
      models: ["a", "b"],
      scopeToken: expect.anything(),
    });
    expect(useModelStore.getState().fallbackModels).toEqual(["a"]);
    // 不再由前端直推 sidecar：宿主落盘后自己推。
    expect(sidecarFetch).not.toHaveBeenCalled();
  });

  it("rolls back the local chain when the host rejects it", async () => {
    useModelStore.setState({ fallbackModels: ["old"] });
    invokeCmd.mockRejectedValueOnce(new Error("offline"));
    await expect(useModelStore.getState().setFallbackModels(["new"])).rejects.toThrow("offline");
    expect(useModelStore.getState().fallbackModels).toEqual(["old"]);
  });

  it("migrates the persisted chain once when the host has none yet", async () => {
    useModelStore.setState({ fallbackModels: ["keep"] });
    hostWith(null);
    await useModelStore.getState().loadAssignments();
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_FALLBACK_MODELS_SET, {
        models: ["keep"],
        scopeToken: expect.anything(),
      }),
    );
    expect(useModelStore.getState().fallbackModels).toEqual(["keep"]);
  });

  it("adopts the host chain after migration and never pushes the local copy", async () => {
    useModelStore.setState({ fallbackModels: ["stale"] });
    hostWith(["host"]);
    await useModelStore.getState().loadAssignments();
    await vi.waitFor(() => expect(useModelStore.getState().fallbackModels).toEqual(["host"]));
    expect(setCalls()).toHaveLength(0);
    expect(sidecarFetch).not.toHaveBeenCalled();
  });
});
