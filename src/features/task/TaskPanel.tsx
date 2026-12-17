/**
 * 任务中心容器（设计 §6.3：只做编排，展示件全收 props）。
 *
 * 列表与节点图画布在任务页内容区内切换，画布在内容区内铺满
 * （不盖侧栏 / 不占整个应用窗口）。任务的创建与
 * 编辑一律走画布，无表单路径；新建须先确认名称。
 *
 * 顶部子页：「任务」（工作流任务）与「对话定时」（`thread-schedule/inbox`：全部定时项 +
 * 运行记录收件箱）；新建 / 模板只属于「任务」子页。
 */
import { useEffect, useState } from "react";
import { LayoutTemplate, ListTodo, Plus, X } from "../../shared/ui/icons";
import { TemplateLibraryModal } from "./templates/TemplateLibraryModal";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { TaskCreateNameModal } from "./components/TaskCreateNameModal";
import { TaskGraphEditor } from "./components/graph/TaskGraphEditor";
import { TaskListCard } from "./components/TaskListCard";
import { TaskRunsModal } from "./components/TaskRunsModal";
import { TaskStartInputsModal } from "./components/TaskStartInputsModal";
import type { StartFieldDef } from "../../types/workflow";
import { useTaskOpenRequestStore } from "../../stores/taskOpenRequestStore";
import { useTaskGraphStore } from "./taskGraphStore";
import { useTaskStore } from "./taskStore";
import {
  TASK_CARD_FRAME_CLASS,
  TASK_CENTER_TAB,
  TASK_GRID_LAYOUT,
  TASK_SKELETON_COUNT,
  type TaskCenterTab,
} from "./constants";
import { ThreadSchedulePage } from "../thread-schedule/inbox/ThreadSchedulePage";
import { ThreadScheduleTabLabel } from "../thread-schedule/inbox/ThreadScheduleTabLabel";
import { useScheduleCenterRequestStore } from "../thread-schedule/titlebar/scheduleCenterRequest";
import { useWorkflowRunsRequest } from "./schedule/useWorkflowRunsRequest";
import { CardSkeletonGrid } from "../../shared/ui/CardSkeleton";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PageHeader, PageIconButton, PagePrimaryButton } from "../../shared/ui/PageHeader";
import { pageBodyIntroAnchor } from "../../shared/ui/pageIntroAnchors";
import {
  PAGE_BODY_PADDING_CLASS,
  PAGE_HEADER_SMALL_ICON_SIZE,
} from "../../shared/ui/pageHeaderStyles";

function DismissibleError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const { t } = useTranslation("tasks");
  return (
    <InlineAlert
      tone="danger"
      role="alert"
      className="mx-6 mt-3"
      actions={
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("action.close")}
          title={t("action.close")}
          className="p-0.5"
        >
          <X size={PAGE_HEADER_SMALL_ICON_SIZE} />
        </button>
      }
    >
      <span className="break-all">{message}</span>
    </InlineAlert>
  );
}

export function TaskPanel() {
  const { t } = useTranslation(["tasks", "shell", "usage-intro"]);
  const {
    tasks,
    tasksLoaded,
    lastRunByTask,
    selectedTaskId,
    runs,
    runDetail,
    runningTaskIds,
    lastError,
    loadTasks,
    deleteTask,
    toggleEnabled,
    selectTask,
    openRunDetail,
    closeRunDetail,
    runNow,
    cancelRun,
    prepareManualRun,
    clearError,
  } = useTaskStore(
    useShallow((s) => ({
      tasks: s.tasks,
      tasksLoaded: s.tasksLoaded,
      lastRunByTask: s.lastRunByTask,
      selectedTaskId: s.selectedTaskId,
      runs: s.runs,
      runDetail: s.runDetail,
      runningTaskIds: s.runningTaskIds,
      lastError: s.lastError,
      loadTasks: s.loadTasks,
      deleteTask: s.deleteTask,
      toggleEnabled: s.toggleEnabled,
      selectTask: s.selectTask,
      openRunDetail: s.openRunDetail,
      closeRunDetail: s.closeRunDetail,
      runNow: s.runNow,
      cancelRun: s.cancelRun,
      prepareManualRun: s.prepareManualRun,
      clearError: s.clearError,
    })),
  );
  const openGraphCreate = useTaskGraphStore((s) => s.openCreate);
  const openGraphEditor = useTaskGraphStore((s) => s.openEditor);
  const graphError = useTaskGraphStore((s) => s.lastError);
  const clearGraphError = useTaskGraphStore((s) => s.clearError);
  const graphEditorOpen = useTaskGraphStore((s) => s.editor !== null);
  const [createPromptOpen, setCreatePromptOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [tab, setTab] = useState<TaskCenterTab>(TASK_CENTER_TAB.TASKS);
  const schedulesTab = tab === TASK_CENTER_TAB.SCHEDULES;
  const [pendingRun, setPendingRun] = useState<{
    taskId: string;
    fields: StartFieldDef[];
  } | null>(null);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const requestedTaskId = useTaskOpenRequestStore((s) => s.taskId);
  useEffect(() => {
    if (!requestedTaskId) return;
    const { preloaded } = useTaskOpenRequestStore.getState();
    useTaskOpenRequestStore.getState().clearRequest();
    if (!preloaded) void openGraphEditor(requestedTaskId);
  }, [openGraphEditor, requestedTaskId]);

  // 消息中心「查看全部定时」→「对话定时」子页：画布开着时不关画布（没有未保存检测，关了会丢编辑），
  // 请求挂着；用户自己关掉画布回到列表时再切子页。挂着期间的多次请求只有一个 pending，切一次。
  const scheduleCenterSeq = useScheduleCenterRequestStore((s) => s.seq);
  useEffect(() => {
    if (graphEditorOpen) return;
    if (useScheduleCenterRequestStore.getState().take()) setTab(TASK_CENTER_TAB.SCHEDULES);
  }, [scheduleCenterSeq, graphEditorOpen]);
  // 消息中心「定时」页签里的工作流条目 → 这个任务的运行记录（同样等画布关掉再取）。
  useWorkflowRunsRequest(setTab, graphEditorOpen);

  const closeRunsModal = () => {
    if (selectedTaskId) void selectTask(selectedTaskId);
    closeRunDetail();
  };

  // 画布视图：在任务页内容区内替换列表。
  if (graphEditorOpen) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">
        <TaskGraphEditor />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <PageHeader
        title={t("nav.automation", { ns: "shell" })}
        description={t("steps.task.body", { ns: "usage-intro" })}
        tabs={{
          items: [
            { id: TASK_CENTER_TAB.TASKS, label: t("threadSchedule.tab.tasks") },
            { id: TASK_CENTER_TAB.SCHEDULES, label: <ThreadScheduleTabLabel /> },
          ],
          value: tab,
          onChange: setTab,
        }}
        actions={
          schedulesTab ? undefined : (
            <>
              <PageIconButton label={t("template.open")} onClick={() => setTemplatesOpen(true)}>
                <LayoutTemplate size={PAGE_HEADER_SMALL_ICON_SIZE} />
              </PageIconButton>
              <PagePrimaryButton onClick={() => setCreatePromptOpen(true)}>
                <Plus size={PAGE_HEADER_SMALL_ICON_SIZE} />
                {t("action.create")}
              </PagePrimaryButton>
            </>
          )
        }
      />

      {lastError && <DismissibleError message={lastError} onDismiss={clearError} />}
      {graphError && <DismissibleError message={graphError} onDismiss={clearGraphError} />}

      <div className={`flex-1 overflow-y-auto ${PAGE_BODY_PADDING_CLASS}`} {...pageBodyIntroAnchor}>
        {schedulesTab ? (
          <ThreadSchedulePage />
        ) : !tasksLoaded ? (
          <CardSkeletonGrid
            count={TASK_SKELETON_COUNT}
            gridClassName={TASK_GRID_LAYOUT}
            frameClassName={TASK_CARD_FRAME_CLASS}
            footer="icons"
          />
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-fg-subtle">
            <ListTodo size={48} strokeWidth={1.2} />
            <p className="text-body">{t("empty.hint")}</p>
          </div>
        ) : (
          <div className={`${TASK_GRID_LAYOUT} sd-card-stagger`}>
            {tasks.map((task) => (
              <TaskListCard
                key={task.id}
                task={task}
                lastRun={lastRunByTask[task.id]}
                running={runningTaskIds.includes(task.id)}
                selected={selectedTaskId === task.id}
                onOpen={() => void openGraphEditor(task.id)}
                onRun={() => {
                  void prepareManualRun(task.id).then((fields) => {
                    if (fields === null) return;
                    if (fields.length === 0) {
                      void runNow(task.id);
                    } else {
                      setPendingRun({ taskId: task.id, fields });
                    }
                  });
                }}
                onCancel={() => cancelRun(task.id)}
                onToggleEnabled={() => void toggleEnabled(task.id)}
                onToggleRuns={() => void selectTask(task.id)}
                onDelete={() => void deleteTask(task.id)}
              />
            ))}
          </div>
        )}
      </div>

      {createPromptOpen && (
        <TaskCreateNameModal
          onCancel={() => setCreatePromptOpen(false)}
          onConfirm={(name) => {
            setCreatePromptOpen(false);
            openGraphCreate(name);
          }}
        />
      )}

      {templatesOpen && (
        <TemplateLibraryModal
          onClose={() => setTemplatesOpen(false)}
          onCreated={() => {
            setTemplatesOpen(false);
            void loadTasks();
          }}
        />
      )}

      {selectedTask && (
        <TaskRunsModal
          taskName={selectedTask.name}
          runs={runs}
          detail={runDetail}
          onOpenDetail={(runId) => void openRunDetail(selectedTask.id, runId)}
          onCloseDetail={closeRunDetail}
          onClose={closeRunsModal}
        />
      )}
      {pendingRun && (
        <TaskStartInputsModal
          fields={pendingRun.fields}
          onCancel={() => setPendingRun(null)}
          onConfirm={(values) => {
            const taskId = pendingRun.taskId;
            setPendingRun(null);
            void runNow(taskId, values);
          }}
        />
      )}
    </div>
  );
}
