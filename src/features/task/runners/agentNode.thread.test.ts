import type { Node } from "@xyflow/react";
import { describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { SSE_STREAM_ID_FIELD, SSE_TYPE_DONE } from "../../../platform/events";
import type { WorkflowNodeData } from "../../../types/workflow";
import type { ExecContext } from "../../flow/engine/types";

const calls: string[] = [];
const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  startAgentStream: vi.fn(),
  listener: null as ((event: { payload: unknown }) => void) | null,
}));

vi.mock("../../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../../api/agent/startAgentStream", () => ({
  startAgentStream: mocks.startAgentStream,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: async (_event: string, handler: (event: { payload: unknown }) => void) => {
    mocks.listener = handler;
    return () => {};
  },
}));
vi.mock("../../../stores/modelStore", () => ({
  useModelStore: {
    getState: () => ({ models: [{ key: "m1", label: "m1", displayName: "m1" }] }),
  },
  resolveModelEffort: () => null,
}));
vi.mock("./runContext", () => ({
  getTaskRunContext: () => ({ taskId: "task-1", runId: "run-1" }),
  recordAgentNodeResult: vi.fn(),
}));

const { execAgent } = await import("./agentNode");

describe("execAgent", () => {
  it("creates the hidden thread row before starting the stream", async () => {
    mocks.invokeCmd.mockImplementation(async (cmd: string) => {
      calls.push(cmd);
    });
    mocks.startAgentStream.mockImplementation(async (request: { stream_id: string }) => {
      calls.push("start_stream");
      mocks.listener?.({
        payload: { [SSE_STREAM_ID_FIELD]: request.stream_id, type: SSE_TYPE_DONE },
      });
    });
    const node = {
      id: "agent_1",
      data: { config: { prompt: "hi", modelKey: "m1" } },
    } as unknown as Node<WorkflowNodeData>;
    const ctx = {
      outputs: new Map(),
      updateProgress: vi.fn(),
      log: vi.fn(),
    } as unknown as ExecContext;

    await execAgent(node, {}, ctx);

    expect(calls).toEqual([CMD.THREAD_CREATE, "start_stream"]);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      CMD.THREAD_CREATE,
      expect.objectContaining({ id: "task-run-1-agent_1", hidden: true, scopeToken: "scope" }),
    );
  });
});
