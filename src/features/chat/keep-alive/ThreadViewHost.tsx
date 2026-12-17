import { useLayoutEffect, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useChatStore } from "../../../stores/chatStore";
import {
  groupFocusDetail,
  THREAD_SWITCH_REASON,
  type ThreadSwitchReason,
} from "../../../stores/chatActions/threadSwitchLog";
import { ArtifactPanelOwnerProvider } from "../../agent-outputs";
import { UndoToastHost } from "../../../shared/ui/UndoToast";
import { ChatThreadView } from "../ChatThreadView";
import type { ThreadHostRegistry } from "./threadHostRegistry";
import type { ThreadMount } from "./threadMountPlan";

const DISPLAY_CONTENTS_CLASS = "contents";

interface ThreadHostFrameProps {
  groupId: string;
  children: ReactNode;
}

/**
 * 视图经 portal 渲染，React 合成事件沿 React 树冒泡而不经过栏的 DOM，所以「按下即聚焦本栏」
 * 与产物面板归属在这里按视图当前所在的栏重新给一遍。
 */
function ThreadHostFrame({ groupId, children }: ThreadHostFrameProps) {
  const focusChatGroup = useChatStore((s) => s.focusChatGroup);
  const focusBy = (reason: ThreadSwitchReason) => (event: SyntheticEvent<HTMLElement>) =>
    focusChatGroup(groupId, reason, groupFocusDetail(event));
  return (
    <div
      className={DISPLAY_CONTENTS_CLASS}
      onPointerDownCapture={focusBy(THREAD_SWITCH_REASON.GROUP_POINTER_DOWN)}
      onMouseDownCapture={focusBy(THREAD_SWITCH_REASON.GROUP_MOUSE_DOWN)}
      onFocusCapture={focusBy(THREAD_SWITCH_REASON.GROUP_DOM_FOCUS)}
    >
      <ArtifactPanelOwnerProvider value={groupId}>{children}</ArtifactPanelOwnerProvider>
    </div>
  );
}

interface ThreadViewHostsProps {
  registry: ThreadHostRegistry;
  mounts: readonly ThreadMount[];
  compact: boolean;
}

/** 全部栏的对话视图，按宿主 key 常驻；须渲染在各栏槽位之后（见 `useThreadHostSlot`）。 */
export function ThreadViewHosts({ registry, mounts, compact }: ThreadViewHostsProps) {
  useLayoutEffect(() => {
    registry.retain(new Set(mounts.map((mount) => mount.key)));
  }, [registry, mounts]);

  return (
    <>
      {/* 输入框「已替换 N 字 · 恢复」（Q-286-11）：侧栏收起时侧栏里那个宿主不在，对话区自己挂一个。 */}
      <UndoToastHost />
      {mounts.map((mount) =>
        createPortal(
          <ThreadHostFrame groupId={mount.groupId}>
            <ChatThreadView
              threadId={mount.threadId}
              active={mount.active}
              focused={mount.focused}
              compact={compact}
            />
          </ThreadHostFrame>,
          registry.hostFor(mount.key),
          mount.key,
        ),
      )}
    </>
  );
}
