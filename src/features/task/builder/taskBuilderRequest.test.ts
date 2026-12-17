import { describe, expect, it, vi } from "vitest";

const RESOURCES = {
  default_model_key: "provider/model",
  models: [{ model_key: "provider/model", name: "Model" }],
  remote_targets: [],
  agent_tools: [],
};
const loadTaskBuilderResources = vi.fn(async () => RESOURCES);
vi.mock("./taskBuilderResources", () => ({ loadTaskBuilderResources }));

const { buildTaskBuilderAgentRequest } = await import("./taskBuilderRequest");

describe("buildTaskBuilderAgentRequest", () => {
  it("透传独立模型、思考强度、history、shell 策略与本机资源", async () => {
    const request = await buildTaskBuilderAgentRequest({
      threadId: "taskbuilder-task-1",
      streamId: "stream-1",
      taskId: "task-1",
      prompt: "继续修复",
      graph: { nodes: [], edges: [] },
      history: [
        { type: "human", role: "user", content: "创建流程" },
        { type: "ai", role: "assistant", content: "已创建" },
      ],
      modelKey: "provider/model",
      enableThinking: true,
      reasoningEffort: "high",
      shellPolicy: "once",
    });

    expect(loadTaskBuilderResources).toHaveBeenCalledWith("provider/model");
    expect(request).toMatchObject({
      thread_id: "taskbuilder-task-1",
      model_key: "provider/model",
      enable_thinking: true,
      reasoning_effort: "high",
      task_builder: true,
      task_builder_shell_policy: "once",
      history: [
        { role: "user", content: "创建流程" },
        { role: "assistant", content: "已创建" },
      ],
      task_builder_context: {
        task_id: "task-1",
        graph: { nodes: [], edges: [] },
        resources: RESOURCES,
      },
    });
    expect(request.task_builder_context.node_schemas.length).toBeGreaterThan(0);
  });
});
