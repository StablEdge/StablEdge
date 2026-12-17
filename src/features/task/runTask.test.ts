import { describe, expect, it, vi } from "vitest";
import type { TaskDefinition } from "./types";
import { runTaskNow } from "./runTask";

describe("runTaskNow branching record", () => {
  it("persists inactive downstream nodes as skipped", async () => {
    const definition: TaskDefinition = {
      schemaVersion: 1,
      id: "task-branch",
      name: "branch",
      enabled: false,
      schedule: null,
      workspace: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      graph: {
        nodes: [
          { type: "start", id: "start", config: { fields: [] } },
          {
            type: "condition",
            id: "condition",
            config: {
              logicalOperator: "and",
              conditions: [{ left: "", operator: "is", right: "false" }],
              maxPasses: 5,
            },
          },
          { type: "end", id: "end" },
        ],
        edges: [
          { from: "start", fromPort: "trigger", to: "condition", toPort: "data" },
          { from: "condition", fromPort: "true", to: "end", toPort: "result" },
        ],
        layout: {},
      },
    };

    const record = await runTaskNow(definition);
    expect(record.status).toBe("succeeded");
    const runs = record.nodeRuns ?? [];
    expect(runs.map((node) => node.nodeId)).toEqual(["start", "condition", "end"]);
    expect(runs.map((node) => node.seq)).toEqual([1, 2, 3]);
    expect(runs.find((node) => node.nodeId === "end")?.status).toBe("skipped");
    expect(record.logs).toBeTruthy();
  });

  it("returns a cancelled task record when cancellation is requested", async () => {
    const now = new Date(0).toISOString();
    const definition: TaskDefinition = {
      schemaVersion: 1,
      id: "task-cancel",
      name: "cancel",
      enabled: false,
      schedule: null,
      workspace: null,
      createdAt: now,
      updatedAt: now,
      graph: {
        nodes: [
          { type: "start", id: "start", config: { fields: [] } },
          { type: "end", id: "end" },
        ],
        edges: [{ from: "start", fromPort: "trigger", to: "end", toPort: "result" }],
        layout: {},
      },
    };

    const record = await runTaskNow(definition, { cancelled: () => true });
    expect(record.status).toBe("cancelled");
  });

  it("blocks media generation before any backend request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const now = new Date(0).toISOString();
    const definition = {
      schemaVersion: 1,
      id: "task-media-blocked",
      name: "media",
      enabled: false,
      schedule: null,
      workspace: null,
      createdAt: now,
      updatedAt: now,
      graph: {
        nodes: [
          { type: "start", id: "start", config: { fields: [] } },
          {
            type: "image_gen",
            id: "image",
            config: {
              outputDir: "D:/exports",
              prompt: "mountain",
              modelKey: null,
              timeoutSecs: 600,
            },
          },
          { type: "end", id: "end" },
        ],
        edges: [],
        layout: {},
      },
    } as TaskDefinition;

    const record = await runTaskNow(definition);

    expect(record.status).toBe("failed");
    expect(record.summary).toContain("MEDIA_BACKEND_NOT_CONFIGURED");
    expect(record.nodeRuns).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
