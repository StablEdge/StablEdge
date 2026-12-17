import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../platform/log", () => ({ logger }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent: vi.fn() },
}));

import { AGENT_SLOTS, useModelStore } from "./modelStore";

const assignmentsWith = (agent: string) =>
  ({
    ...Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])),
    agent,
  }) as Record<(typeof AGENT_SLOTS)[number], string>;

const allNull = () => Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, null]));

describe("loadAssignments error state", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    logger.error.mockReset();
    useModelStore.setState({
      assignments: assignmentsWith("claude"),
      slotEfforts: {},
      assignmentsLoadError: null,
    });
  });

  it("keeps the local value but flags the error and logs when GET fails", async () => {
    invokeCmd.mockRejectedValueOnce(
      Object.assign(new Error("sidecar unreachable"), { code: "AGENT_OP_FAILED" }),
    );

    await useModelStore.getState().loadAssignments();

    const state = useModelStore.getState();
    expect(state.assignmentsLoadError).toBe("AGENT_OP_FAILED");
    expect(state.assignments.agent).toBe("claude");
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("load assignments failed"),
      expect.objectContaining({ code: "AGENT_OP_FAILED" }),
    );
  });

  it("falls back to a stable code for unstructured errors", async () => {
    invokeCmd.mockRejectedValueOnce("boom");

    await useModelStore.getState().loadAssignments();

    expect(useModelStore.getState().assignmentsLoadError).toBe("INTERNAL_UNKNOWN");
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("clears the error after the next successful GET", async () => {
    useModelStore.setState({ assignmentsLoadError: "AGENT_OP_FAILED" });
    invokeCmd.mockResolvedValueOnce({ success: true, data: { ...allNull(), agent: "claude" } });

    await useModelStore.getState().loadAssignments();

    expect(useModelStore.getState().assignmentsLoadError).toBeNull();
    expect(useModelStore.getState().assignments.agent).toBe("claude");
  });
});
