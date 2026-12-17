import { useCallback, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { Edge, Node } from "@xyflow/react";

import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { taskGraphToFlow } from "../../graphAdapter";
import type { TaskGraph } from "../../types";
import { commitTaskSubgraph, type ParentTaskCanvas } from "./taskGraphEditorModel";

interface UseTaskGraphSubgraphOptions {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  setNodes: Dispatch<SetStateAction<Node<WorkflowNodeData>[]>>;
  setEdges: Dispatch<SetStateAction<Edge<WorkflowEdgeData>[]>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  fitView: (options?: { padding?: number }) => Promise<boolean>;
}

export function useTaskGraphSubgraph({
  nodes,
  edges,
  setNodes,
  setEdges,
  setSelectedId,
  fitView,
}: UseTaskGraphSubgraphOptions) {
  const [parentCanvas, setParentCanvas] = useState<ParentTaskCanvas | null>(null);

  const enterSubgraph = useCallback(
    (nodeId: string) => {
      if (parentCanvas) return;
      const container = nodes.find((node) => node.id === nodeId);
      if (!container) return;
      const graph = container.data.config.subgraph as TaskGraph | undefined;
      if (!graph) return;
      const child = taskGraphToFlow(graph);
      setParentCanvas({
        nodes,
        edges,
        containerId: nodeId,
        label: container.data.label,
      });
      setNodes(child.nodes);
      setEdges(child.edges);
      setSelectedId(null);
      requestAnimationFrame(() => void fitView({ padding: 0.2 }));
    },
    [edges, fitView, nodes, parentCanvas, setEdges, setNodes, setSelectedId],
  );

  const exitSubgraph = useCallback(() => {
    if (!parentCanvas) return;
    const restored = commitTaskSubgraph(parentCanvas, nodes, edges);
    setNodes(restored.nodes);
    setEdges(restored.edges);
    setParentCanvas(null);
    setSelectedId(parentCanvas.containerId);
    requestAnimationFrame(() => void fitView({ padding: 0.2 }));
  }, [edges, fitView, nodes, parentCanvas, setEdges, setNodes, setSelectedId]);

  return { parentCanvas, enterSubgraph, exitSubgraph };
}
