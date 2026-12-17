import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { TASK_GRAPH_OPERATION } from "../../constants";
import {
  applyTaskGraphOperation,
  taskGraphSnapshot,
  type TaskGraphOperationEvent,
} from "../../builder/graphOpApplier";
import {
  builderRunDetail,
  runBuilderTaskTest,
  summarizeBuilderRun,
} from "../../builder/testRunBridge";
import { useTaskBuilderStore } from "../../builder/taskBuilderStore";
import { useTaskRunTraceStore } from "../../observability/taskRunTraceStore";
import type { TaskMetaForm } from "../../types";
import { BuilderPanel } from "./BuilderPanel";

const EMPTY_CONVERSATIONS: never[] = [];
const EMPTY_TAB_IDS: never[] = [];

interface TaskBuilderBridgeProps {
  taskId: string;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  meta: TaskMetaForm;
  setNodes: Dispatch<SetStateAction<Node<WorkflowNodeData>[]>>;
  setEdges: Dispatch<SetStateAction<Edge<WorkflowEdgeData>[]>>;
  updateMeta: (patch: Partial<TaskMetaForm>) => void;
}

export function TaskBuilderBridge({
  taskId,
  nodes,
  edges,
  meta,
  setNodes,
  setEdges,
  updateMeta,
}: TaskBuilderBridgeProps) {
  const stateRef = useRef({ nodes, edges, meta });
  stateRef.current = { nodes, edges, meta };

  const open = useTaskBuilderStore((state) => state.open);
  const panelMode = useTaskBuilderStore((state) => state.panelMode);
  const position = useTaskBuilderStore((state) => state.floatingPosition);
  const size = useTaskBuilderStore((state) => state.floatingSize);
  const dockedWidth = useTaskBuilderStore((state) => state.dockedWidth);
  // 缺省回退必须是模块级稳定引用：selector 里 `?? []` 字面量每次返回新数组，
  // useSyncExternalStore 会视为快照永远变化 → 无限重渲染（update depth 超限）。
  const conversations =
    useTaskBuilderStore((state) => state.conversationsByTask[taskId]) ?? EMPTY_CONVERSATIONS;
  const openTabIds =
    useTaskBuilderStore((state) => state.openTabIdsByTask[taskId]) ?? EMPTY_TAB_IDS;
  const openConversations = openTabIds.flatMap(
    (id) => conversations.find((item) => item.id === id) ?? [],
  );
  const activeThreadId = useTaskBuilderStore((state) => state.activeThreadByTask[taskId] ?? null);
  const segments = useTaskBuilderStore((state) => state.segments);
  const streaming = useTaskBuilderStore((state) => state.streaming);
  const streamingThreadId = useTaskBuilderStore((state) => state.streamingThreadId);
  const streamingTurnId = useTaskBuilderStore((state) => state.streamingTurnId);
  const error = useTaskBuilderStore((state) => state.error);
  const question = useTaskBuilderStore((state) => state.pendingQuestion);
  const approval = useTaskBuilderStore((state) => state.pendingApproval);
  const shellPolicy = useTaskBuilderStore((state) => state.shellPolicy);
  const modelKey = useTaskBuilderStore((state) => state.modelKey);
  const effortByModel = useTaskBuilderStore((state) => state.effortByModel);
  const enableThinking = useTaskBuilderStore((state) => state.enableThinking);
  const setOpen = useTaskBuilderStore((state) => state.setOpen);
  const setPanelMode = useTaskBuilderStore((state) => state.setPanelMode);
  const setPosition = useTaskBuilderStore((state) => state.setFloatingPosition);
  const setSize = useTaskBuilderStore((state) => state.setFloatingSize);
  const setDockedWidth = useTaskBuilderStore((state) => state.setDockedWidth);
  const setShellPolicy = useTaskBuilderStore((state) => state.setShellPolicy);
  const setModelKey = useTaskBuilderStore((state) => state.setModelKey);
  const setModelEffort = useTaskBuilderStore((state) => state.setModelEffort);
  const setEnableThinking = useTaskBuilderStore((state) => state.setEnableThinking);
  const hydrate = useTaskBuilderStore((state) => state.hydrate);
  const createConversation = useTaskBuilderStore((state) => state.createConversation);
  const switchConversation = useTaskBuilderStore((state) => state.switchConversation);
  const closeConversation = useTaskBuilderStore((state) => state.closeConversation);
  const reorderConversation = useTaskBuilderStore((state) => state.reorderConversation);
  const send = useTaskBuilderStore((state) => state.send);
  const abort = useTaskBuilderStore((state) => state.abort);
  const submitQuestion = useTaskBuilderStore((state) => state.submitQuestion);
  const submitApproval = useTaskBuilderStore((state) => state.submitApproval);

  const handleOperation = useCallback(
    async (event: TaskGraphOperationEvent) => {
      const builder = useTaskBuilderStore.getState();
      if (event.operation === TASK_GRAPH_OPERATION.RUN_TASK) {
        builder.reserveTestRun();
        const trace = useTaskRunTraceStore.getState();
        trace.begin(taskId);
        try {
          const record = await runBuilderTaskTest(stateRef.current.nodes, stateRef.current.edges, {
            onTrace: (next) => useTaskRunTraceStore.getState().apply(next),
            onNodeStatus: (nodeId, status, extra) => {
              const nextNodes = stateRef.current.nodes.map((node) =>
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
              );
              stateRef.current = { ...stateRef.current, nodes: nextNodes };
              setNodes(nextNodes);
            },
          });
          builder.setLastRun(record);
          return summarizeBuilderRun(record);
        } finally {
          useTaskRunTraceStore.getState().finish();
        }
      }
      if (event.operation === TASK_GRAPH_OPERATION.RUN_RESULT) {
        if (!builder.lastRun) throw new Error("当前没有可读取的测试运行结果");
        const nodeId =
          typeof event.arguments.node_id === "string" ? event.arguments.node_id : undefined;
        return builderRunDetail(builder.lastRun, nodeId);
      }
      const applied = applyTaskGraphOperation(stateRef.current, event);
      stateRef.current = {
        nodes: applied.nodes,
        edges: applied.edges,
        meta: applied.meta,
      };
      setNodes(applied.nodes);
      setEdges(applied.edges);
      if (applied.meta !== meta) updateMeta(applied.meta);
      return applied.result;
    },
    [meta, setEdges, setNodes, taskId, updateMeta],
  );

  useEffect(() => {
    useTaskBuilderStore.getState().attachOperationHandler(handleOperation);
    return () => {
      useTaskBuilderStore.getState().attachOperationHandler(null);
    };
  }, [handleOperation]);

  useEffect(() => {
    void hydrate(taskId, meta.name);
  }, [hydrate, meta.name, taskId]);

  if (!open) return null;
  return (
    <BuilderPanel
      mode={panelMode}
      position={position}
      size={size}
      dockedWidth={dockedWidth}
      conversations={conversations}
      openConversations={openConversations.length > 0 ? openConversations : conversations}
      activeThreadId={activeThreadId}
      segments={segments}
      busy={streaming}
      streaming={streaming && activeThreadId === streamingThreadId}
      streamingConversationId={streamingThreadId}
      streamingTurnId={streamingTurnId}
      error={!streamingThreadId || activeThreadId === streamingThreadId ? error : null}
      question={activeThreadId === streamingThreadId ? question : null}
      approval={activeThreadId === streamingThreadId ? approval : null}
      shellPolicy={shellPolicy}
      modelKey={modelKey}
      effortByModel={effortByModel}
      enableThinking={enableThinking}
      onModeChange={setPanelMode}
      onPositionChange={setPosition}
      onSizeChange={setSize}
      onDockedWidthChange={setDockedWidth}
      onCreateConversation={() => void createConversation(taskId, meta.name)}
      onSwitchConversation={(threadId) => void switchConversation(taskId, threadId)}
      onCloseConversation={(threadId) => void closeConversation(taskId, threadId, meta.name)}
      onReorderConversation={(dragId, targetId, placement) =>
        reorderConversation(taskId, dragId, targetId, placement)
      }
      onSend={(prompt) => void send(taskId, meta.name, prompt, taskGraphSnapshot(stateRef.current))}
      onAbort={() => void abort()}
      onAnswer={(answer) => void submitQuestion(answer)}
      onApprove={(approved, scope) => void submitApproval(approved, scope)}
      onShellPolicyChange={setShellPolicy}
      onModelChange={setModelKey}
      onModelEffortChange={setModelEffort}
      onThinkingChange={setEnableThinking}
      onClose={() => setOpen(false)}
    />
  );
}
