import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type IsValidConnection,
  type Node,
} from "@xyflow/react";

import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { buildTaskNodeDefaultConfig } from "../../builder/graphOpApplier";
import { taskNodeLabel } from "../../graphAdapter";
import type { PaletteDragState } from "./PaletteDragPreview";
import {
  buildTaskConnectionEdge,
  findTaskPort,
  isProtectedTaskNode,
  isTaskConnectionAllowed,
  patchTaskNodeConfig,
  replaceTaskEdge,
} from "./taskGraphEditorModel";

const SPAWN = { baseX: 160, baseY: 120, stepX: 48, stepY: 48, wrap: 6 } as const;

export function useTaskGraphCanvasEditing(
  initialNodes: Node<WorkflowNodeData>[],
  initialEdges: Edge<WorkflowEdgeData>[],
  screenToFlowPosition: (position: { x: number; y: number }) => { x: number; y: number },
) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<WorkflowNodeData>>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge<WorkflowEdgeData>>(initialEdges);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [paletteDrag, setPaletteDrag] = useState<PaletteDragState | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const spawnCount = useRef(0);

  const findPort = useCallback(
    (nodeId: string | null, handle: string | null | undefined, dir: "in" | "out") =>
      findTaskPort(nodes, nodeId, handle, dir),
    [nodes],
  );

  const isValidConnection: IsValidConnection = useCallback(
    (connection) => {
      const source = findPort(connection.source, connection.sourceHandle, "out");
      const target = findPort(connection.target, connection.targetHandle, "in");
      return isTaskConnectionAllowed(connection, source, target, edges);
    },
    [edges, findPort],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      const sourcePort = findPort(connection.source, connection.sourceHandle, "out");
      const edge = buildTaskConnectionEdge(connection, sourcePort);
      setEdges((current) => replaceTaskEdge(current, edge));
    },
    [findPort, setEdges],
  );

  /** 追加并选中新节点（右侧配置面板随之打开），返回新节点 id 供调用方补边。 */
  const addNode = useCallback(
    (nodeType: string, position?: { x: number; y: number }): string => {
      const sequence = spawnCount.current;
      spawnCount.current += 1;
      const id = `${nodeType}_${Date.now().toString(36)}_${sequence}`;
      const node: Node<WorkflowNodeData> = {
        id,
        type: "workflowNode",
        position: position ?? {
          x: SPAWN.baseX + (sequence % SPAWN.wrap) * SPAWN.stepX,
          y: SPAWN.baseY + (sequence % SPAWN.wrap) * SPAWN.stepY,
        },
        deletable: nodeType !== "start" && nodeType !== "end",
        data: {
          nodeType,
          label: taskNodeLabel(nodeType),
          config: buildTaskNodeDefaultConfig(nodeType),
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
      setNodes((current) => [
        ...current.map((item) => ({ ...item, selected: false })),
        { ...node, selected: true },
      ]);
      setSelectedId(id);
      return id;
    },
    [setNodes],
  );

  const startPaletteDrag = useCallback(
    (nodeType: string, event: ReactPointerEvent) => {
      const origin = { x: event.clientX, y: event.clientY };
      setPaletteDrag({ nodeType, pos: origin });

      const onMove = (pointerEvent: PointerEvent) => {
        setPaletteDrag((current) =>
          current
            ? { ...current, pos: { x: pointerEvent.clientX, y: pointerEvent.clientY } }
            : current,
        );
      };
      const onUp = (pointerEvent: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setPaletteDrag(null);

        const rect = canvasRef.current?.getBoundingClientRect();
        const overCanvas =
          rect !== undefined &&
          pointerEvent.clientX >= rect.left &&
          pointerEvent.clientX <= rect.right &&
          pointerEvent.clientY >= rect.top &&
          pointerEvent.clientY <= rect.bottom;
        const moved =
          Math.abs(pointerEvent.clientX - origin.x) > 4 ||
          Math.abs(pointerEvent.clientY - origin.y) > 4;

        if (overCanvas) {
          addNode(
            nodeType,
            screenToFlowPosition({ x: pointerEvent.clientX, y: pointerEvent.clientY }),
          );
        } else if (!moved) {
          addNode(nodeType);
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [addNode, screenToFlowPosition],
  );

  const onConfigChange = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      setNodes((current) => patchTaskNodeConfig(current, nodeId, patch));
    },
    [setNodes],
  );

  const selectNode = useCallback(
    (nodeId: string | null) => {
      setSelectedId(nodeId);
      setNodes((current) =>
        current.map((node) => ({ ...node, selected: nodeId !== null && node.id === nodeId })),
      );
      if (nodeId !== null) {
        setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
      }
    },
    [setEdges, setNodes],
  );

  const selectEdge = useCallback(
    (edgeId: string) => {
      setSelectedId(null);
      setNodes((current) => current.map((node) => ({ ...node, selected: false })));
      setEdges((current) => current.map((edge) => ({ ...edge, selected: edge.id === edgeId })));
    },
    [setEdges, setNodes],
  );

  const clearSelection = useCallback(() => {
    setSelectedId(null);
    setNodes((current) => current.map((node) => ({ ...node, selected: false })));
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
  }, [setEdges, setNodes]);

  const deleteNode = useCallback(
    (nodeId: string) => {
      const target = nodes.find((node) => node.id === nodeId);
      if (!target || isProtectedTaskNode(target)) return;
      setNodes((current) => current.filter((node) => node.id !== nodeId));
      setEdges((current) =>
        current.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
      );
      setSelectedId((current) => (current === nodeId ? null : current));
    },
    [nodes, setEdges, setNodes],
  );

  useEffect(() => {
    const handleDeleteKey = (event: KeyboardEvent) => {
      if ((event.key !== "Delete" && event.key !== "Backspace") || !selectedId) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      const selected = nodes.find((node) => node.id === selectedId);
      if (!selected || isProtectedTaskNode(selected)) return;
      event.preventDefault();
      deleteNode(selectedId);
    };
    window.addEventListener("keydown", handleDeleteKey);
    return () => window.removeEventListener("keydown", handleDeleteKey);
  }, [deleteNode, nodes, selectedId]);

  return {
    nodes,
    setNodes,
    onNodesChange,
    edges,
    setEdges,
    onEdgesChange,
    selectedId,
    setSelectedId,
    paletteDrag,
    canvasRef,
    isValidConnection,
    onConnect,
    addNode,
    startPaletteDrag,
    onConfigChange,
    selectNode,
    selectEdge,
    clearSelection,
    deleteNode,
  };
}
