import { render, screen } from "@testing-library/react";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import type { WorkflowNodeData } from "../../../types/workflow";
import type { FlowNodeRegistry } from "./registryContext";
import { FlowNodeRegistryProvider } from "./registryContext";
import { BaseFlowNode } from "./BaseFlowNode";

const registry: FlowNodeRegistry = {
  getDef: () => ({
    type: "llm",
    label: "node.llm",
    category: "ai",
    icon: "Brain",
    inputs: [],
    outputs: [],
    configSchema: {},
    maxExecutions: 1,
  }),
  getEffectiveOutputs: () => [],
  translateLabel: (key, options) =>
    key === "node.danglingRef"
      ? `引用变量不可用：${String(options?.ref)}`
      : key === "node.llm"
        ? "LLM"
        : key,
};

function renderNode(data: Partial<WorkflowNodeData>) {
  const props = {
    id: "llm_1",
    selected: false,
    data: {
      nodeType: "llm",
      label: "LLM",
      config: {},
      runStatus: "idle",
      progress: 0,
      passCount: 0,
      durationMs: null,
      tokenCount: null,
      inputData: {},
      outputData: {},
      outputAssets: [],
      error: null,
      ...data,
    },
  } as unknown as NodeProps<never>;
  return render(
    <ReactFlowProvider>
      <FlowNodeRegistryProvider value={registry}>
        <BaseFlowNode {...props} />
      </FlowNodeRegistryProvider>
    </ReactFlowProvider>,
  );
}

describe("BaseFlowNode config issues", () => {
  it("warns about a broken variable ref while idle", () => {
    const { container } = renderNode({ configIssues: ["{{text_input_1.text}}"] });
    expect(screen.getByText("引用变量不可用：{{text_input_1.text}}")).toBeTruthy();
    expect(container.firstElementChild?.className).toContain("border-flow-status-attention");
  });

  it("counts the remaining broken refs in the same node", () => {
    renderNode({ configIssues: ["{{a.text}}", "{{b.text}}", "{{c.text}}"] });
    expect(screen.getByText(/\+2/)).toBeTruthy();
  });

  it("lets a run error take the line instead", () => {
    renderNode({
      runStatus: "error",
      error: "引用变量不可用: {{text_input_1.text}}",
      configIssues: ["{{text_input_1.text}}"],
    });
    expect(screen.getByText("引用变量不可用: {{text_input_1.text}}")).toBeTruthy();
    expect(screen.queryByText(/引用变量不可用：/)).toBeNull();
  });
});
