import { useCallback, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { Edge, Node } from "@xyflow/react";

import type { StartFieldDef, WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { runBuilderTaskTest } from "../../builder/testRunBridge";
import { useTaskRunTraceStore } from "../../observability/taskRunTraceStore";

interface UseTaskGraphTestRunOptions {
  taskId: string;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  startFields: StartFieldDef[];
  setNodes: Dispatch<SetStateAction<Node<WorkflowNodeData>[]>>;
  openTestSidebar: () => void;
}

export function useTaskGraphTestRun({
  taskId,
  nodes,
  edges,
  startFields,
  setNodes,
  openTestSidebar,
}: UseTaskGraphTestRunOptions) {
  const [running, setRunning] = useState(false);

  const runGraph = useCallback(
    async (startInputs?: Record<string, unknown>) => {
      setRunning(true);
      const trace = useTaskRunTraceStore.getState();
      trace.begin(taskId);
      setNodes((current) =>
        current.map((node) => ({
          ...node,
          data: {
            ...node.data,
            runStatus: "idle",
            progress: 0,
            passCount: 0,
            durationMs: null,
            inputData: {},
            outputData: {},
            error: null,
          },
        })),
      );
      try {
        await runBuilderTaskTest(nodes, edges, {
          startInputs,
          onTrace: (next) => useTaskRunTraceStore.getState().apply(next),
          onNodeStatus: (nodeId, status, extra) => {
            setNodes((current) =>
              current.map((node) =>
                node.id === nodeId
                  ? {
                      ...node,
                      data: {
                        ...node.data,
                        ...extra,
                        runStatus: status as WorkflowNodeData["runStatus"],
                      },
                    }
                  : node,
              ),
            );
          },
        });
      } finally {
        setRunning(false);
        useTaskRunTraceStore.getState().finish();
      }
    },
    [edges, nodes, setNodes, taskId],
  );

  const requestRun = useCallback(() => {
    openTestSidebar();
    if (startFields.length === 0) void runGraph();
  }, [openTestSidebar, runGraph, startFields.length]);

  return { running, runGraph, requestRun };
}
