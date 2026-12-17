/**
 * 插件面板的稳定挂载层。
 *
 * # 为什么不能跟着布局树走
 *
 * 布局一变（藏栏、拖块、切预设），投影树的拓扑就变，React 会把那个叶子卸掉再在别处挂上。
 * 更狠的是：**iframe 只要在 DOM 里换了父节点就会重新加载**（移出文档即销毁浏览上下文），
 * 所以「把同一个 DOM 搬进新槽位」同样保不住插件——页面照样从头再来。
 *
 * # 做法
 *
 * 面板住在一层固定定位的浮层里，DOM 父节点自始至终不变；布局树里只放一个占位槽，浮层按
 * 槽位的 `getBoundingClientRect` 把自己摆到同一个位置。iframe 从头到尾没被动过，于是布局
 * 怎么改都不会刷新。槽位暂时不在（面板被隐藏）时浮层只是 `display:none`，会话与页面态都还在。
 *
 * z-index 取一个很低的值：要盖住工作区背景，但必须让所有弹窗、菜单、模态（z-20 起步）继续
 * 压在它上面。
 */
import { AlertTriangle, Loader2, RefreshCw, X } from "../../shared/ui/icons";
import { useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { WorkspaceHeader } from "../../shared/ui/WorkspaceHeader";
import {
  WORKSPACE_HEADER_ICON_BUTTON_CLASS,
  WORKSPACE_PANE_FRAME_CLASS,
} from "../../shared/ui/workspacePaneStyles";
import { useFloatingSlotRect, type SlotRect } from "./floatingSlotRect";
import { PluginWorkspaceBoundary } from "./PluginWorkspaceBoundary";
import { PluginWorkspacePane } from "./PluginWorkspacePane";
import {
  getPluginWorkspaceSlot,
  setPluginWorkspaceSlot,
  subscribePluginWorkspaceSlots,
} from "./pluginWorkspaceSlotRegistry";
import { PluginFilesMissingActions } from "./PluginFilesMissingActions";
import type { PluginWorkspaceRecoveryReason } from "./pluginWorkspaceEntries";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";
import { workspaceTitle } from "./pluginWorkspaceLabels";

/**
 * 布局树里的插件叶子：只占位，不养 iframe。
 *
 * 它把自己这块 DOM 登记给 {@link PluginWorkspaceMountLayer}，后者据此对齐浮层位置。
 */
export function PluginWorkspaceLayoutSlot({ leafId }: { leafId: WorkspaceLeafId }) {
  // 用 state + layout effect 登记，而不是内联 callback ref：内联函数每次 render 换身份，
  // React 会先 null 再挂上，登记表跟着抖。
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    setPluginWorkspaceSlot(leafId, node);
    return () => setPluginWorkspaceSlot(leafId, null);
  }, [leafId, node]);

  return (
    <div
      ref={setNode}
      className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden"
      data-plugin-workspace-slot={leafId}
    />
  );
}

/** 所有已打开插件面板的常驻宿主；挂在对话工作区外壳上，随它一起保活。 */
export function PluginWorkspaceMountLayer() {
  const sessions = usePluginWorkspaceStore((state) => state.sessions);
  const recoveries = usePluginWorkspaceStore((state) => state.recoveries);
  const leafIds = useMemo(
    () => [...new Set([...Object.keys(sessions), ...Object.keys(recoveries)])] as WorkspaceLeafId[],
    [recoveries, sessions],
  );
  if (leafIds.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[5]">
      {leafIds.map((leafId) => (
        <PluginWorkspaceFloatingPane key={leafId} leafId={leafId} />
      ))}
    </div>
  );
}

function PluginWorkspaceFloatingPane({ leafId }: { leafId: WorkspaceLeafId }) {
  const rect = usePluginSlotRect(leafId);
  const recovery = usePluginWorkspaceStore((state) => state.recoveries[leafId]);
  return (
    <div
      className="pointer-events-auto absolute flex flex-col overflow-hidden"
      data-plugin-workspace-pane={leafId}
      style={
        rect
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              clipPath: rect.clip ?? undefined,
            }
          : { display: "none" }
      }
    >
      {recovery ? (
        <PluginWorkspaceRecoveryPane leafId={leafId} />
      ) : (
        <PluginWorkspaceBoundary leafId={leafId}>
          <PluginWorkspacePane leafId={leafId} />
        </PluginWorkspaceBoundary>
      )}
    </div>
  );
}

function PluginWorkspaceRecoveryPane({ leafId }: { leafId: WorkspaceLeafId }) {
  const { t, i18n } = useTranslation("workspace");
  const recovery = usePluginWorkspaceStore((state) => state.recoveries[leafId]);
  const retry = usePluginWorkspaceStore((state) => state.retry);
  const close = usePluginWorkspaceStore((state) => state.close);
  if (!recovery) return null;
  const retrying = recovery.state === "retrying";
  const filesMissing = recovery.reason === "files_missing";
  const title = workspaceTitle(recovery.definition, i18n.language, null);
  return (
    <section
      className={`flex h-full min-h-0 flex-col overflow-hidden ${WORKSPACE_PANE_FRAME_CLASS}`}
      data-plugin-workspace-recovery={leafId}
    >
      <WorkspaceHeader
        rightActions={
          <button
            type="button"
            onClick={() => void close(leafId)}
            className={WORKSPACE_HEADER_ICON_BUTTON_CLASS}
            title={t("pluginWorkspace.close")}
            aria-label={t("pluginWorkspace.close")}
          >
            <X size={14} />
          </button>
        }
      >
        <span className="min-w-0 truncate text-body font-medium text-fg" title={title}>
          {title}
        </span>
      </WorkspaceHeader>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="flex size-10 items-center justify-center rounded-full bg-warning/10 text-warning">
          <AlertTriangle size={20} />
        </div>
        <div className="space-y-1">
          <p className="text-body font-medium text-fg">{t(recoveryTitleKey(recovery.reason))}</p>
          <p className="max-w-lg text-caption text-fg-muted">
            {filesMissing
              ? t("pluginWorkspace.recovery.filesMissingHint")
              : t("pluginWorkspace.recovery.preserved")}
          </p>
        </div>
        {filesMissing ? (
          <PluginFilesMissingActions leafId={leafId} pluginId={recovery.definition.pluginId} />
        ) : (
          <p className="line-clamp-3 max-w-lg text-caption text-fg-subtle" title={recovery.message}>
            {recovery.message}
          </p>
        )}
        <button
          type="button"
          disabled={retrying}
          onClick={() => void retry(leafId)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-caption font-medium text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {retrying ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {retrying ? t("pluginWorkspace.recovery.retrying") : t("pluginWorkspace.recovery.retry")}
        </button>
      </div>
    </section>
  );
}

function recoveryTitleKey(reason: PluginWorkspaceRecoveryReason): string {
  if (reason === "session_expired") return "pluginWorkspace.recovery.sessionExpired";
  if (reason === "files_missing") return "pluginWorkspace.recovery.filesMissing";
  return "pluginWorkspace.recovery.unavailable";
}

/** 跟踪某个插件槽位当前的位置与大小；槽位不在场时返回 `null`。 */
function usePluginSlotRect(leafId: WorkspaceLeafId): SlotRect | null {
  const [slot, setSlot] = useState<HTMLElement | null>(() => getPluginWorkspaceSlot(leafId));

  useLayoutEffect(() => {
    const read = () => getPluginWorkspaceSlot(leafId);
    setSlot(read());
    return subscribePluginWorkspaceSlots(() => {
      setSlot((current) => {
        const next = read();
        return next === current ? current : next;
      });
    });
  }, [leafId]);

  // 测量与跟随（RO、布局通知、滑出逐帧）与插件编辑器保活层共用，见 floatingSlotRect。
  return useFloatingSlotRect(slot);
}
