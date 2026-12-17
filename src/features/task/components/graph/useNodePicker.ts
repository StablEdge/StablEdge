/**
 * 拖线松手在空白处时弹节点选择层（内测反馈 0100）：判定、开关与选中后的
 * 「加节点 + 补边」。判定和计算都在 `nodePickerModel` / `nodePickerCandidates`，这里只管状态。
 */
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { Edge, Node, OnConnectEnd, Position, XYPosition } from "@xyflow/react";

import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import {
  buildNodePickerGroups,
  resolveNodePickerOrigin,
  type NodePickerGroup,
  type NodePickerOrigin,
} from "./nodePickerCandidates";
import {
  buildPickedConnection,
  clientPointOf,
  flattenNodePickerGroups,
  isPickedConnectionValid,
  pickedNodePosition,
  shouldOpenNodePicker,
} from "./nodePickerModel";
import { buildTaskConnectionEdge, replaceTaskEdge } from "./taskGraphEditorModel";

export interface NodePickerSession {
  origin: NodePickerOrigin;
  /** 松手点屏幕坐标（选择层锚点）。 */
  anchor: XYPosition;
  /** 松手点画布坐标（新节点落点、预览虚线终点）。 */
  dropFlowPoint: XYPosition;
  /** 拖出端口中心的画布坐标与朝向（预览虚线起点）。 */
  from: XYPosition;
  fromPosition: Position;
  groups: NodePickerGroup[];
}

interface UseNodePickerArgs {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  setEdges: Dispatch<SetStateAction<Edge<WorkflowEdgeData>[]>>;
  addNode: (nodeType: string, position?: XYPosition) => string;
  screenToFlowPosition: (position: XYPosition) => XYPosition;
  excludedTypes: ReadonlySet<string>;
}

export function useNodePicker({
  nodes,
  edges,
  setEdges,
  addNode,
  screenToFlowPosition,
  excludedTypes,
}: UseNodePickerArgs) {
  const [session, setSession] = useState<NodePickerSession | null>(null);

  const close = useCallback(() => setSession(null), []);

  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      if (!shouldOpenNodePicker(state, event.target)) return;
      const origin = resolveNodePickerOrigin(nodes, state.fromHandle);
      const anchor = clientPointOf(event);
      if (!origin || !anchor || !state.from || !state.fromPosition) return;
      setSession({
        origin,
        anchor,
        dropFlowPoint: screenToFlowPosition(anchor),
        from: state.from,
        fromPosition: state.fromPosition,
        groups: buildNodePickerGroups(origin, excludedTypes),
      });
    },
    [excludedTypes, nodes, screenToFlowPosition],
  );

  const select = useCallback(
    (nodeType: string) => {
      if (!session) return;
      setSession(null);
      const candidate = flattenNodePickerGroups(session.groups).find(
        (item) => item.type === nodeType,
      );
      if (!candidate?.port) return;
      const id = addNode(
        nodeType,
        pickedNodePosition(session.dropFlowPoint, session.origin.direction),
      );
      const picked = buildPickedConnection(session.origin, id, candidate.port);
      if (!isPickedConnectionValid(picked, edges)) return;
      const edge = buildTaskConnectionEdge(picked.connection, picked.sourcePort);
      setEdges((current) => replaceTaskEdge(current, edge));
    },
    [addNode, edges, session, setEdges],
  );

  return {
    session,
    /** 开始新的拖线、平移或缩放画布都收起选择层，不创建任何东西。 */
    onConnectStart: close,
    onMoveStart: close,
    onConnectEnd,
    close,
    select,
  };
}
