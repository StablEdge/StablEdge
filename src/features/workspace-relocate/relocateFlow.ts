/**
 * 找不到文件夹的项目「重新定位」（0.4.7，契约 `.scratch-review/0.4.7-archive-mw/接口-A项目重定位.md`）。
 *
 * 流程：前端先挡本窗口看得到的运行中对话 → 选目录 → `previewRelocate` →
 * - `idempotent_refresh`（其实没搬，如移动硬盘重新插上）：直接 `confirmReconcile(plan, false)`，感叹号由 store 的 `load()` 刷掉；
 * - `move`：交给 `WorkspaceRelocateHost` 弹确认框，确认后 `confirmReconcile(plan, true)`。
 * 重定位不改归档状态，一律传 `restoreArchived: false`。项目清单、文件树的刷新由 store 和 `archive-sync`
 * 的 `workspace_relocated` 监听负责，这里不另写监听。
 */
import { create } from "zustand";
import { i18n } from "../../i18n";
import { pickDirectoryPath } from "../../platform/dialog";
import { logger } from "../../platform/log";
import { showUndoToast, type UndoToastAction } from "../../shared/ui/undoToastStore";
import { useWorkspaceStore, type ScopedWorkspaceReconcilePlan } from "../../stores/workspaceStore";
import { isThreadRunning, projectThreadIds } from "../workspace-archive/archiveActions";
import { relocateFailure } from "./relocateErrors";

export interface RelocateTarget {
  uuid: string;
  name: string;
}

export interface PendingRelocate {
  target: RelocateTarget;
  scopedPlan: ScopedWorkspaceReconcilePlan;
}

interface RelocateState {
  /** 等用户在确认框里确认的计划；没有时为 null。 */
  pending: PendingRelocate | null;
  /** 选目录、预览或确认进行中（防重复点击，确认框按钮置灰）。 */
  busy: boolean;
}

export const useRelocateStore = create<RelocateState>(() => ({ pending: null, busy: false }));

const RELOCATE_TOAST_MS = 6000;
const NO_RESTORE = { restoreArchived: false } as const;

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, { ns: "workspace", ...options });
}

function notify(message: string, testId: string, actions?: UndoToastAction[]): void {
  showUndoToast({ message, actions, testId, durationMs: RELOCATE_TOAST_MS });
}

function workspaceName(uuid: string): string | undefined {
  return useWorkspaceStore.getState().state?.workspaces.find((ws) => ws.uuid === uuid)?.name;
}

function notifyFailure(error: unknown, target: RelocateTarget): void {
  const failure = relocateFailure(error, workspaceName);
  logger.warn("[workspace-relocate] failed", error);
  if (failure.refresh) {
    void useWorkspaceStore
      .getState()
      .load()
      .catch((e: unknown) => logger.warn("[workspace-relocate] reload failed", e));
  }
  const actions: UndoToastAction[] | undefined = failure.retry
    ? [{ key: "retry", label: t("relocate.retry"), onSelect: () => void startRelocate(target) }]
    : undefined;
  notify(t(failure.key, failure.params), "relocate-failed-toast", actions);
}

/** 点感叹号 / 右键「重新定位项目文件夹…」。 */
export async function startRelocate(target: RelocateTarget): Promise<void> {
  if (useRelocateStore.getState().busy) return;
  const running = projectThreadIds(target.uuid).filter(isThreadRunning);
  if (running.length > 0) {
    notify(t("relocate.error.threadRunning", { count: running.length }), "relocate-failed-toast");
    return;
  }
  useRelocateStore.setState({ busy: true, pending: null });
  try {
    const path = await pickDirectoryPath({ title: t("relocate.pickTitle", { name: target.name }) });
    if (!path) return;
    const store = useWorkspaceStore.getState();
    const scopedPlan = await store.previewRelocate(target.uuid, path);
    const { action } = scopedPlan.plan;
    if (action === "idempotent_refresh") {
      await store.confirmReconcile(scopedPlan, false, NO_RESTORE);
      notify(t("relocate.reconnected"), "relocate-toast");
      return;
    }
    if (action !== "move") throw new Error(`unexpected relocate plan action: ${action}`);
    useRelocateStore.setState({ pending: { target, scopedPlan } });
  } catch (error) {
    notifyFailure(error, target);
  } finally {
    useRelocateStore.setState({ busy: false });
  }
}

/** 确认框「重新定位」。 */
export async function confirmPendingRelocate(): Promise<void> {
  const { pending, busy } = useRelocateStore.getState();
  if (!pending || busy) return;
  const { target, scopedPlan } = pending;
  useRelocateStore.setState({ busy: true });
  try {
    const result = await useWorkspaceStore
      .getState()
      .confirmReconcile(scopedPlan, true, NO_RESTORE);
    useRelocateStore.setState({ pending: null });
    const path = result.relocated?.newPath ?? scopedPlan.plan.canonicalPath;
    const warnings = result.relocated?.warnings ?? [];
    // 文件型记录没改成的条目不回滚库（宿主留了续做键），提示条数，明细进日志。
    if (warnings.length > 0) logger.warn("[workspace-relocate] partial rewrite", warnings);
    notify(
      warnings.length > 0
        ? t("relocate.doneWithWarnings", { name: target.name, count: warnings.length })
        : t("relocate.done", { name: target.name, path }),
      "relocate-toast",
    );
  } catch (error) {
    useRelocateStore.setState({ pending: null });
    notifyFailure(error, target);
  } finally {
    useRelocateStore.setState({ busy: false });
  }
}

export function cancelPendingRelocate(): void {
  if (useRelocateStore.getState().busy) return;
  useRelocateStore.setState({ pending: null });
}
