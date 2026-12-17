import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent: vi.fn() },
}));

import { AGENT_SLOTS, useModelStore, type ChatModel } from "./modelStore";

const emptyAssignments = () =>
  Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])) as Record<
    (typeof AGENT_SLOTS)[number],
    string
  >;

describe("model assignment sidecar wire contract", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    useModelStore.setState({ assignments: emptyAssignments(), slotEfforts: {} });
  });

  it("rehydrates persisted assignments with nulls instead of empty strings", async () => {
    useModelStore.setState({
      assignments: { ...emptyAssignments(), agent: "claude" },
    });
    invokeCmd
      .mockResolvedValueOnce({
        data: { agent: null, planner: null, critic: null, subagent: null, vision: null },
      })
      .mockResolvedValueOnce({
        data: { agent: "claude", planner: null, critic: null, subagent: null, vision: null },
      });

    await useModelStore.getState().loadAssignments();

    expect(invokeCmd).toHaveBeenNthCalledWith(2, CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
      assignments: {
        agent: "claude",
        planner: null,
        critic: null,
        subagent_fast: null,
        subagent: null,
        subagent_deep: null,
        vision: null,
      },
      scopeToken: expect.anything(),
    });
  });

  it("sends explicit null when clearing a slot and no empty or auto values", async () => {
    useModelStore.setState({
      assignments: { ...emptyAssignments(), agent: "claude", planner: "qwen" },
    });
    invokeCmd.mockResolvedValueOnce({
      data: { agent: null, planner: "qwen", critic: null, subagent: null, vision: null },
    });

    await useModelStore.getState().updateAssignment("agent", "");

    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
      assignments: {
        agent: null,
        planner: "qwen",
        critic: null,
        subagent_fast: null,
        subagent: null,
        subagent_deep: null,
        vision: null,
        efforts: { agent: null },
      },
      scopeToken: expect.anything(),
    });
    expect(useModelStore.getState().assignments).toEqual({
      agent: "",
      planner: "qwen",
      critic: "",
      subagent_fast: "",
      subagent: "",
      subagent_deep: "",
      vision: "",
    });
  });
});

const model = (key: string, effortIds: string[]) =>
  ({
    key,
    label: key,
    displayName: key,
    thinkingEfforts: effortIds.map((id) => ({ id, display_name: id })),
  }) as unknown as ChatModel;

const lastWireEfforts = () => {
  const [, args] = invokeCmd.mock.calls.at(-1) as [string, { assignments: { efforts?: unknown } }];
  return args.assignments.efforts;
};

describe("per-slot thinking effort", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue({ data: {} });
    useModelStore.setState({
      models: [model("m", ["low", "high"]), model("n", ["high"]), model("plain", [])],
      assignments: { ...emptyAssignments(), agent: "m", planner: "m" },
      slotEfforts: { agent: "high" },
    });
  });

  it("two slots on the same model keep independent efforts", async () => {
    await useModelStore.getState().updateAssignment("planner", "m", "low");

    expect(useModelStore.getState().slotEfforts).toEqual({ agent: "high", planner: "low" });
    // 只发本槽：没出现的槽 sidecar 不动。
    expect(lastWireEfforts()).toEqual({ planner: "low" });
  });

  it("never clears other slots' efforts when the local table is empty or stale", async () => {
    // 首屏未加载完 / 加载失败 / 多窗口：本地档位表是空的。
    useModelStore.setState({ slotEfforts: {} });
    await useModelStore.getState().updateAssignment("planner", "m", "low");
    expect(lastWireEfforts()).toEqual({ planner: "low" });
    expect(lastWireEfforts()).not.toHaveProperty("agent");
  });

  it("drops slot efforts the slot's model no longer offers and clears only those slots", async () => {
    invokeCmd.mockResolvedValueOnce({
      data: { agent: "m", planner: "m", efforts: { agent: "retired", planner: "low" } },
    });
    await useModelStore.getState().loadAssignments();
    await vi.waitFor(() =>
      expect(useModelStore.getState().slotEfforts).toEqual({ planner: "low" }),
    );
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
      assignments: expect.objectContaining({ efforts: { agent: null } }),
      scopeToken: expect.anything(),
    });
  });

  it("keeps the effort when the new model still offers it and drops it otherwise", async () => {
    await useModelStore.getState().updateAssignment("agent", "n");
    expect(useModelStore.getState().slotEfforts).toEqual({ agent: "high" });

    await useModelStore.getState().updateAssignment("agent", "plain");
    expect(useModelStore.getState().slotEfforts).toEqual({});
    expect((lastWireEfforts() as Record<string, unknown>).agent).toBeNull();
  });

  it("clearing a slot drops its effort", async () => {
    await useModelStore.getState().updateAssignment("agent", "");
    expect(useModelStore.getState().slotEfforts).toEqual({});
  });

  it("adopts the sidecar echo and rolls back both tables on failure", async () => {
    invokeCmd.mockResolvedValueOnce({
      data: { agent: "m", planner: "m", efforts: { agent: "low", planner: "high" } },
    });
    await useModelStore.getState().updateAssignment("planner", "m", "high");
    expect(useModelStore.getState().slotEfforts).toEqual({ agent: "low", planner: "high" });

    invokeCmd.mockRejectedValueOnce(new Error("down"));
    await expect(useModelStore.getState().updateAssignment("planner", "n", "high")).rejects.toThrow(
      "down",
    );
    expect(useModelStore.getState().assignments.planner).toBe("m");
    expect(useModelStore.getState().slotEfforts).toEqual({ agent: "low", planner: "high" });
  });

  it("loads slot efforts from the sidecar snapshot", async () => {
    invokeCmd.mockResolvedValueOnce({ data: { agent: "m", efforts: { agent: "low", nope: "x" } } });
    await useModelStore.getState().loadAssignments();
    expect(useModelStore.getState().slotEfforts).toEqual({ agent: "low" });
  });
});
