import { RelocateConfirmDialog } from "./RelocateConfirmDialog";
import { cancelPendingRelocate, confirmPendingRelocate, useRelocateStore } from "./relocateFlow";

/** 重定位确认框的挂载点（侧栏项目列表里挂一份）；状态在 `relocateFlow` 的 store 里。 */
export function WorkspaceRelocateHost() {
  const pending = useRelocateStore((s) => s.pending);
  const busy = useRelocateStore((s) => s.busy);
  if (!pending) return null;
  return (
    <RelocateConfirmDialog
      name={pending.target.name}
      plan={pending.scopedPlan.plan}
      busy={busy}
      onConfirm={() => void confirmPendingRelocate()}
      onCancel={cancelPendingRelocate}
    />
  );
}
