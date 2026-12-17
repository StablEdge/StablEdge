/**
 * 任务节点图编辑器（任务页内视图，设计 §6.3 画布搭建；结构对齐视频创作：
 * 左 palette / 中画布 / 右配置面板，任务创建与编辑一律在此）。
 *
 * 由 `TaskPanel` 在编辑会话打开时替换列表视图，铺满任务页内容区，
 * 不盖侧栏。复用 Flow 通用件：
 * 节点卡片（`TaskFlowNode` → `BaseFlowNode`）、连接规则
 * （`features/flow/canvas/connectionRules`）；画布状态是会话内本地态
 * （`useNodesState`），保存时整图交给 `taskGraphStore.saveEditor` 落盘。
 * 右侧面板：测试运行侧栏盖住卡片配置 / 任务设置；AI 搭建可停靠在更右侧。
 */
import { useCallback, useEffect, useMemo } from "react";
import { X } from "../../../../shared/ui/icons";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { StartFieldDef } from "../../../../types/workflow";
import { autoLayout } from "../../../flow/canvas/autoLayout";
import { selectIsDark, useThemeStore } from "../../../../stores/themeStore";
import { withVarRefIssues } from "../../../flow/engine/varRefAudit";
import { useTaskBuilderStore } from "../../builder/taskBuilderStore";
import { TASK_BUILDER_BROWSER_AVOID } from "../../constants";
import { useTaskRunTraceStore } from "../../observability/taskRunTraceStore";
import { useTaskGraphStore, type TaskGraphEditorSession } from "../../taskGraphStore";
import { TaskBuilderBridge } from "./TaskBuilderBridge";
import { NodePickerPopover } from "./NodePickerPopover";
import { NodePickerPreviewEdge } from "./NodePickerPreviewEdge";
import { PaletteDragPreview } from "./PaletteDragPreview";
import { TaskGraphCanvas } from "./TaskGraphCanvas";
import { TaskGraphEditorSidePanel } from "./TaskGraphEditorSidePanel";
import { TaskGraphEditorToolbar } from "./TaskGraphEditorToolbar";
import { TaskGraphPalette } from "./TaskGraphPalette";
import { useNodePicker } from "./useNodePicker";
import { useTaskGraphCanvasEditing } from "./useTaskGraphCanvasEditing";
import { useTaskGraphSubgraph } from "./useTaskGraphSubgraph";
import { useTaskGraphTestRun } from "./useTaskGraphTestRun";

const EMPTY_START_FIELDS: StartFieldDef[] = [];

export function TaskGraphEditor() {
  const editor = useTaskGraphStore((s) => s.editor);
  if (!editor) return null;
  return (
    <ReactFlowProvider>
      <EditorInner key={editor.taskId} session={editor} />
    </ReactFlowProvider>
  );
}

function EditorInner({ session }: { session: TaskGraphEditorSession }) {
  const saving = useTaskGraphStore((s) => s.saving);
  const lastError = useTaskGraphStore((s) => s.lastError);
  const clearError = useTaskGraphStore((s) => s.clearError);
  const closeEditor = useTaskGraphStore((s) => s.closeEditor);
  const saveEditor = useTaskGraphStore((s) => s.saveEditor);
  const updateMeta = useTaskGraphStore((s) => s.updateMeta);
  const meta = useTaskGraphStore((s) => s.editor?.meta) ?? session.meta;
  const isDark = useThemeStore(selectIsDark);
  const { fitView, screenToFlowPosition } = useReactFlow();
  const builderOpen = useTaskBuilderStore((s) => s.open);
  const builderMode = useTaskBuilderStore((s) => s.panelMode);
  const setBuilderOpen = useTaskBuilderStore((s) => s.setOpen);
  const testSidebarOpen = useTaskRunTraceStore((s) => s.sidebarOpen);
  const openTestSidebar = useTaskRunTraceStore((s) => s.openSidebar);
  const closeTestSidebar = useTaskRunTraceStore((s) => s.closeSidebar);

  useEffect(
    () => () => {
      const builder = useTaskBuilderStore.getState();
      void builder.abort();
      builder.clear();
      useTaskRunTraceStore.getState().reset();
    },
    [],
  );

  const {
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
  } = useTaskGraphCanvasEditing(session.nodes, session.edges, screenToFlowPosition);

  const { parentCanvas, enterSubgraph, exitSubgraph } = useTaskGraphSubgraph({
    nodes,
    edges,
    setNodes,
    setEdges,
    setSelectedId,
    fitView,
  });

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId],
  );

  const startFields = useMemo((): StartFieldDef[] => {
    const start = nodes.find((node) => node.data.nodeType === "start");
    return Array.isArray(start?.data.config.fields)
      ? (start.data.config.fields as StartFieldDef[])
      : EMPTY_START_FIELDS;
  }, [nodes]);

  // 死引用在编辑期就标出来，不用等跑到那个节点才报「引用变量不可用」。
  const canvasNodes = useMemo(() => withVarRefIssues(nodes), [nodes]);

  const { running, runGraph, requestRun } = useTaskGraphTestRun({
    taskId: session.taskId,
    nodes,
    edges,
    startFields,
    setNodes,
    openTestSidebar,
  });

  const excludedNodeTypes = useMemo(
    () =>
      parentCanvas
        ? new Set(["start", "end", "iteration", "loop", "human_review"])
        : new Set(["start", "end"]),
    [parentCanvas],
  );

  const nodePicker = useNodePicker({
    nodes,
    edges,
    setEdges,
    addNode,
    screenToFlowPosition,
    excludedTypes: excludedNodeTypes,
  });
  const pickerSession = nodePicker.session;

  const handleAutoLayout = useCallback(() => {
    setNodes((ns) => autoLayout(ns, edges));
    // 等节点位置写入 ReactFlow store 后再适配视口
    requestAnimationFrame(() => {
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 200 }));
    });
  }, [edges, fitView, setNodes]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-surface min-h-0">
      <TaskGraphEditorToolbar
        meta={meta}
        saving={saving}
        running={running}
        nodeCount={nodes.length}
        builderOpen={builderOpen}
        parentLabel={parentCanvas?.label ?? null}
        onMetaChange={updateMeta}
        onExitSubgraph={exitSubgraph}
        onRequestRun={requestRun}
        onAutoLayout={handleAutoLayout}
        onToggleBuilder={() => setBuilderOpen(!builderOpen)}
        onSave={() => void saveEditor(nodes, edges)}
        onClose={parentCanvas ? exitSubgraph : closeEditor}
      />

      {lastError && (
        <div
          className="flex items-start gap-2 border-b border-danger-border
                        bg-red-50 dark:bg-red-500/10 px-4 py-2"
        >
          <span className="flex-1 text-caption text-danger break-all">{lastError}</span>
          <button onClick={clearError} className="p-0.5 text-danger">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="relative flex flex-1 overflow-hidden min-h-0">
        <TaskGraphPalette onDragStart={startPaletteDrag} excludedTypes={excludedNodeTypes} />

        <div
          ref={canvasRef}
          {...{ [TASK_BUILDER_BROWSER_AVOID.canvasAreaAttr]: "true" }}
          className="flex-1 relative min-h-0 min-w-0"
        >
          <TaskGraphCanvas
            nodes={canvasNodes}
            edges={edges}
            isDark={isDark}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectStart={nodePicker.onConnectStart}
            onConnectEnd={nodePicker.onConnectEnd}
            onMoveStart={nodePicker.onMoveStart}
            isValidConnection={isValidConnection}
            onSelectNode={selectNode}
            onSelectEdge={selectEdge}
            onEnterSubgraph={enterSubgraph}
            onClearSelection={clearSelection}
          >
            {pickerSession && (
              <NodePickerPreviewEdge
                from={pickerSession.from}
                fromPosition={pickerSession.fromPosition}
                to={pickerSession.dropFlowPoint}
                dataType={pickerSession.origin.port.dataType}
              />
            )}
          </TaskGraphCanvas>
          {pickerSession && (
            <NodePickerPopover
              anchor={pickerSession.anchor}
              direction={pickerSession.origin.direction}
              groups={pickerSession.groups}
              onSelect={nodePicker.select}
              onClose={nodePicker.close}
            />
          )}
          {builderOpen && builderMode === "floating" && (
            <TaskBuilderBridge
              taskId={session.taskId}
              nodes={nodes}
              edges={edges}
              meta={meta}
              setNodes={setNodes}
              setEdges={setEdges}
              updateMeta={updateMeta}
            />
          )}
        </div>

        <TaskGraphEditorSidePanel
          testSidebarOpen={testSidebarOpen}
          startFields={startFields}
          running={running}
          selectedNode={selectedNode}
          nodes={nodes}
          edges={edges}
          meta={meta}
          onRun={(values) => void runGraph(values)}
          onSelectNode={selectNode}
          onCloseTestSidebar={closeTestSidebar}
          onConfigChange={onConfigChange}
          onEditSubgraph={enterSubgraph}
          onDeleteNode={deleteNode}
          onMetaChange={updateMeta}
        />

        {builderOpen && builderMode === "docked" && (
          <TaskBuilderBridge
            taskId={session.taskId}
            nodes={nodes}
            edges={edges}
            meta={meta}
            setNodes={setNodes}
            setEdges={setEdges}
            updateMeta={updateMeta}
          />
        )}
      </div>

      {paletteDrag && <PaletteDragPreview nodeType={paletteDrag.nodeType} pos={paletteDrag.pos} />}
    </div>
  );
}
