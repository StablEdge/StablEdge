import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../../../i18n";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { NodePortsTab } from "./NodePortsTab";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function data(
  partial: Partial<WorkflowNodeData> & Pick<WorkflowNodeData, "nodeType">,
): WorkflowNodeData {
  return {
    label: partial.nodeType,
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
    ...partial,
  };
}

describe("NodePortsTab", () => {
  it("lists the start trigger plus dynamic field ports", () => {
    render(
      <NodePortsTab
        data={data({
          nodeType: "start",
          config: {
            fields: [
              {
                id: "query",
                label: "问题",
                type: "text",
                required: true,
                defaultValue: "",
              },
            ],
          },
        })}
      />,
    );
    expect(screen.getByText("query")).toBeTruthy();
    expect(screen.getByText("问题")).toBeTruthy();
    expect(screen.getAllByText("trigger").length).toBeGreaterThan(0);
    expect(screen.getByText("text")).toBeTruthy();
  });

  it("lists llm inputs and outputs from the static spec", () => {
    render(<NodePortsTab data={data({ nodeType: "llm" })} />);
    expect(screen.getByText("context")).toBeTruthy();
    expect(screen.getAllByText("structured").length).toBeGreaterThan(0);
  });
});
