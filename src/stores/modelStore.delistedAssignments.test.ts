import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { DAB_ERROR_CODE } from "../entities/errors";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent: vi.fn() },
}));

import { AGENT_SLOTS, useModelStore, type AgentSlot, type ChatModel } from "./modelStore";
import { useDelistedSlotNoticeStore } from "../features/model-delisting/delistedSlotNotice";

const model = (key: string): ChatModel => ({ key, label: key, displayName: key });
const CATALOG = new Set(["model-y"]);

const assignmentsOf = (patch: Partial<Record<AgentSlot, string>>) =>
  ({
    ...Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])),
    ...patch,
  }) as Record<AgentSlot, string>;

/** 模拟 sidecar 的整表校验：任一非 null key 不在目录里就整笔拒绝，否则回写整表。 */
function sidecarLike(cmd: string, args?: { assignments?: Record<string, unknown> }) {
  if (cmd === CMD.AGENT_MODEL_ASSIGNMENTS_GET) {
    return Promise.resolve({ data: Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, null])) });
  }
  const wire = args?.assignments ?? {};
  for (const slot of AGENT_SLOTS) {
    const value = wire[slot];
    if (typeof value === "string" && !CATALOG.has(value)) {
      return Promise.reject(new Error(`Model '${value}' not found or disabled`));
    }
  }
  const data = Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, wire[slot] ?? null]));
  return Promise.resolve({ success: true, data });
}

const lastWire = () => {
  const call = invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE)
    .at(-1);
  return (call?.[1] as { assignments: Record<string, unknown> }).assignments;
};

describe("delisted side slots never block an assignment write", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(sidecarLike);
    useDelistedSlotNoticeStore.setState({ cleared: {} });
    useModelStore.setState({
      models: [model("model-y")],
      catalogStatus: "ready",
      assignments: assignmentsOf({ agent: "model-x", subagent: "model-x" }),
      slotEfforts: {},
    });
  });

  it("clears the other delisted slot to follow-default so the pick sticks", async () => {
    const result = await useModelStore.getState().updateAssignment("agent", "model-y");

    expect(result.cleared).toEqual([{ slot: "subagent", modelKey: "model-x" }]);
    expect(lastWire()).toMatchObject({ agent: "model-y", subagent: null });
    expect(useModelStore.getState().assignments).toMatchObject({ agent: "model-y", subagent: "" });
    expect(useDelistedSlotNoticeStore.getState().cleared).toEqual({ subagent: "model-x" });

    // 被清掉的槽仍可改选；改选后不再提示。
    await useModelStore.getState().updateAssignment("subagent", "model-y");
    expect(useModelStore.getState().assignments.subagent).toBe("model-y");
    expect(useDelistedSlotNoticeStore.getState().cleared).toEqual({});
  });

  it("keeps the table untouched while the catalog is not ready (fail-closed)", async () => {
    useModelStore.setState({ catalogStatus: "unavailable" });

    await expect(useModelStore.getState().updateAssignment("agent", "model-y")).rejects.toThrow(
      "model-x",
    );

    expect(lastWire()).toMatchObject({ agent: "model-y", subagent: "model-x" });
    expect(useModelStore.getState().assignments).toMatchObject({
      agent: "model-x",
      subagent: "model-x",
    });
    expect(useDelistedSlotNoticeStore.getState().cleared).toEqual({});
  });

  it("rejects a pick that is not in the catalog without calling the host", async () => {
    await expect(
      useModelStore.getState().updateAssignment("agent", "model-z"),
    ).rejects.toMatchObject({ code: DAB_ERROR_CODE.MODEL_NOT_FOUND });

    expect(invokeCmd).not.toHaveBeenCalled();
    expect(useModelStore.getState().assignments.agent).toBe("model-x");
  });

  it("reconcile push after an empty sidecar sends delisted slots as null", async () => {
    useModelStore.setState({
      assignments: assignmentsOf({ agent: "model-y", planner: "model-x" }),
    });

    await useModelStore.getState().loadAssignments();

    expect(lastWire()).toMatchObject({ agent: "model-y", planner: null });
    expect(useModelStore.getState().assignments).toMatchObject({ agent: "model-y", planner: "" });
    expect(useModelStore.getState().assignmentsLoadError).toBeNull();
    expect(useDelistedSlotNoticeStore.getState().cleared).toEqual({ planner: "model-x" });
  });

  it("remembers slots the host restore dropped so the user is told about them", async () => {
    useModelStore.setState({
      assignments: assignmentsOf({ agent: "model-y", planner: "model-x" }),
    });
    invokeCmd.mockImplementationOnce(() =>
      Promise.resolve({ data: { ...assignmentsOf({ agent: "model-y" }), planner: null } }),
    );

    await useModelStore.getState().loadAssignments();

    expect(useModelStore.getState().assignments).toMatchObject({ agent: "model-y", planner: "" });
    expect(useDelistedSlotNoticeStore.getState().cleared).toEqual({ planner: "model-x" });
  });
});
