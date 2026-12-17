import { render } from "@testing-library/react";
import type { Node } from "@xyflow/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { VariableRefInputBase } from "./VariableRefInputBase";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.ref ? `${key}:${String(options.ref)}` : key,
  }),
}));

function textNode(id: string): Node<WorkflowNodeData> {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      nodeType: "text_input",
      label: `文本 ${id}`,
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
    },
  };
}

const outputs = () => [
  {
    id: "text",
    label: "文本",
    dataType: "text" as const,
    required: false,
    cardinality: "single" as const,
  },
];

function renderInput(value: string) {
  return render(
    <VariableRefInputBase
      value={value}
      onChange={() => {}}
      nodes={[textNode("text_input_2"), textNode("llm_1")]}
      edges={[]}
      selectedNodeId="llm_1"
      getEffectiveOutputs={outputs}
    />,
  );
}

describe("VariableRefInputBase chips", () => {
  it("renders a live ref as its node / port label", () => {
    const { container } = renderInput("{{text_input_2.text}}");
    const chip = container.querySelector("[data-ref]") as HTMLElement;
    expect(chip.textContent).toContain("文本 text_input_2 / 文本");
    expect(chip.dataset.refMissing).toBeUndefined();
    expect(chip.className).toContain("text-info");
  });

  it("marks a ref whose node is gone so it is visible before running", () => {
    const { container } = renderInput("{{text_input_1.text}}");
    const chip = container.querySelector("[data-ref]") as HTMLElement;
    expect(chip.dataset.refMissing).toBe("true");
    expect(chip.className).toContain("text-danger");
    expect(chip.title).toBe("variableRef.missing:{{text_input_1.text}}");
  });
});
