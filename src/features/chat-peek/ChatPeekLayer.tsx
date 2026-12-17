import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { ConfirmModal } from "../../components/Layout/projectFiles/ConfirmModal";
import { WORKSPACE_PANE_FRAME_CLASS } from "../../shared/ui/workspacePaneStyles";
import {
  cancelDiscardPeek,
  closePeek,
  discardAndClosePeek,
  dismissPeek,
  pinPeek,
  useChatPeekStore,
} from "./chatPeekStore";
import { ChatPeekPanel } from "./ChatPeekPanel";
import {
  APP_ROOT_ID,
  PEEK_DOCK_EASING,
  PEEK_DOCK_TRANSITION_MS,
  PEEK_ENTER_DISTANCE_PX,
  PEEK_SETTLE_SLACK_MS,
  PEEK_SPLITTER_ATTR,
} from "./constants";
import {
  PREF_KEY_CHAT_PEEK_RATIO,
  PREF_KEY_CHAT_PEEK_SIDE,
  PEEK_DOCK_SIDE,
  peekDockFromPrefValues,
  writePeekDockSettings,
  type PeekDockSettings,
} from "./peekDockPrefs";
import { PeekDockSplitter } from "./PeekDockSplitter";
import { peekEnterOffset, type PeekRectLike, type PeekDock } from "./peekGeometry";
import { prefersReducedMotion, usePeekDock } from "./usePeekDock";

/** 页面上有模态框时 Esc / 外部点击归模态框处理。 */
function hasOpenModal(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

/**
 * 外部点击关闭：只认落在应用根节点内、预览窗之外的点击。弹出菜单 / 模态框挂在 body
 * 下的 portal 里，不算外部；拖选文字后松手也不算，免得复制一段回复就把预览关掉。
 */
function useOutsideClickClose(panelRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let armed = false;
    let seqAtDown = -1;
    const isOutside = (target: EventTarget | null) =>
      target instanceof Node &&
      !!document.getElementById(APP_ROOT_ID)?.contains(target) &&
      !panelRef.current?.contains(target) &&
      !(target instanceof Element && target.closest(`[${PEEK_SPLITTER_ATTR}]`));
    const onPointerDown = (event: PointerEvent) => {
      armed = isOutside(event.target) && !hasOpenModal();
      seqAtDown = useChatPeekStore.getState().openSeq;
    };
    const onClick = (event: MouseEvent) => {
      if (!armed) return;
      armed = false;
      if (!isOutside(event.target)) return;
      if (useChatPeekStore.getState().openSeq !== seqAtDown) return;
      if (window.getSelection()?.toString()) return;
      closePeek();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick);
    };
  }, [panelRef]);
}

/** Esc 关闭；Monaco 补全 / 查找框、输入框菜单等已消费 Esc 的会 preventDefault，不抢。 */
function useEscapeClose() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (useChatPeekStore.getState().confirmingDiscard || hasOpenModal()) return;
      closePeek();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** 订阅用户设置；拖动分隔条期间用本地比例预览，松手才写回偏好。 */
function usePeekDockSettings(dragRatio: number | null): PeekDockSettings {
  const side = useUiPreferences((s) => s.values[PREF_KEY_CHAT_PEEK_SIDE]);
  const ratio = useUiPreferences((s) => s.values[PREF_KEY_CHAT_PEEK_RATIO]);
  const saved = useMemo(
    () =>
      peekDockFromPrefValues({
        [PREF_KEY_CHAT_PEEK_SIDE]: side,
        [PREF_KEY_CHAT_PEEK_RATIO]: ratio,
      }),
    [side, ratio],
  );
  return dragRatio === null ? saved : { ...saved, ratio: dragRatio };
}

/**
 * 面板外层按「展开宽度」动画，贴住滑入侧；里层固定为最终宽度并从滑入侧平移进场，
 * 编辑器在动画过程中不必反复重排。
 */
function panelStyles(
  dock: PeekDock,
  frame: PeekRectLike,
  entered: boolean,
  animate: boolean,
): { outer: CSSProperties; inner: CSSProperties } {
  const { region } = dock;
  const isRight = region.side === PEEK_DOCK_SIDE.RIGHT;
  const transition = animate
    ? `width ${PEEK_DOCK_TRANSITION_MS}ms ${PEEK_DOCK_EASING}, opacity ${PEEK_DOCK_TRANSITION_MS}ms ${PEEK_DOCK_EASING}`
    : "none";
  const anchor = isRight
    ? { right: frame.width - region.left - region.width }
    : { left: region.left };
  return {
    outer: {
      ...anchor,
      top: region.top,
      height: region.height,
      width: entered ? region.width : 0,
      opacity: entered ? 1 : 0,
      transition,
    },
    inner: {
      [isRight ? "right" : "left"]: 0,
      width: region.width,
      transform: entered ? "none" : peekEnterOffset(region.side, PEEK_ENTER_DISTANCE_PX),
      transition: animate ? `transform ${PEEK_DOCK_TRANSITION_MS}ms ${PEEK_DOCK_EASING}` : "none",
    },
  };
}

function ChatPeekSurface({ tabId }: { tabId: string }) {
  const { t } = useTranslation("workspace");
  const hostRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const resizing = dragRatio !== null;
  const settings = usePeekDockSettings(dragRatio);
  const { dock, frame, conversationRef } = usePeekDock(hostRef, settings);
  const tab = useEditorStore((s) => s.tabs.find((candidate) => candidate.id === tabId));
  const confirming = useChatPeekStore((s) => s.confirmingDiscard);
  const [entered, setEntered] = useState(false);
  const [settled, setSettled] = useState(false);
  const [animate] = useState(() => !prefersReducedMotion());

  useOutsideClickClose(panelRef);
  useEscapeClose();

  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true));
    const timer = window.setTimeout(
      () => setSettled(true),
      animate ? PEEK_DOCK_TRANSITION_MS + PEEK_SETTLE_SLACK_MS : 0,
    );
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [animate]);

  // 承载标签在别处被关掉（编辑器里关闭、文件被删）时预览窗跟着收起。
  useEffect(() => {
    if (!tab) dismissPeek();
  }, [tab]);

  const styles = dock && frame ? panelStyles(dock, frame, entered, animate && !resizing) : null;

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0 z-20">
      {dock && styles && tab ? (
        <>
          <div
            ref={panelRef}
            role="region"
            aria-label={t("peek.label")}
            data-chat-peek
            data-peek-side={dock.region.side}
            data-peek-overlay={dock.overlay || undefined}
            data-workspace-pane-kind="editor"
            className={`pointer-events-auto absolute overflow-hidden ${
              dock.overlay ? "rounded-lg shadow-lg" : ""
            } ${WORKSPACE_PANE_FRAME_CLASS}`}
            style={styles.outer}
          >
            <div className="absolute inset-y-0 flex flex-col" style={styles.inner}>
              <ChatPeekPanel tab={tab} settled={settled} />
            </div>
          </div>
          {entered && (
            <PeekDockSplitter
              dock={dock}
              settings={settings}
              conversationRef={conversationRef}
              resizing={resizing}
              onResizeStart={() => setDragRatio(settings.ratio)}
              onResize={setDragRatio}
              onResizeEnd={() => {
                writePeekDockSettings(settings);
                setDragRatio(null);
              }}
            />
          )}
        </>
      ) : null}
      {confirming && tab && isFileTab(tab) ? (
        <ConfirmModal
          title={t("peek.discardTitle")}
          message={t("peek.discardMessage", { name: tab.name })}
          confirmLabel={t("peek.discardConfirm")}
          onConfirm={discardAndClosePeek}
          onCancel={cancelDiscardPeek}
        />
      ) : null}
    </div>
  );
}

/**
 * 对话临时编辑器：贴着对话区的左侧或右侧（用户设置）滑入，只挤占对话区；对话剩余宽度
 * 不足时改为浮在对话之上。
 *
 * 编辑器栏一旦显示（顶部栏点亮或换了布局预设），预览内容就地转为常驻编辑器标签；
 * 切换会话或进入布局编辑时被动收起，未保存的修改留在编辑器标签里不丢。
 */
export function ChatPeekLayer({
  editorPanelHidden,
  suspended,
}: {
  editorPanelHidden: boolean;
  suspended: boolean;
}) {
  const target = useChatPeekStore((s) => s.target);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const threadRef = useRef(activeThreadId);

  useEffect(() => {
    if (!editorPanelHidden) pinPeek();
  }, [editorPanelHidden, target]);

  useEffect(() => {
    if (suspended) dismissPeek();
  }, [suspended, target]);

  useEffect(() => {
    if (threadRef.current === activeThreadId) return;
    threadRef.current = activeThreadId;
    dismissPeek();
  }, [activeThreadId]);

  if (!target || suspended || !editorPanelHidden) return null;
  return <ChatPeekSurface key={target.kind} tabId={target.tabId} />;
}
