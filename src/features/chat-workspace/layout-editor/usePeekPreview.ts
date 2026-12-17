import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  WORKSPACE_PANE_KIND,
  collectLeafIds,
  leafKindOf,
  type WorkspaceLeafId,
  type WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";
import { resolveChatPaneVisibility, type ChatPaneHiddenFlags } from "../chatPaneVisibility";
import { LAYOUT_FLASH_MS } from "./constants";
import { LAYOUT_PEEK_ATTR } from "./PeekDockPreview";

const NO_LEAVES: ReadonlySet<WorkspaceLeafId> = new Set();

export interface PeekPreviewState {
  open: boolean;
  /** 不能预览的原因；null 表示可以。 */
  disabledReason: string | null;
  flashLeafIds: ReadonlySet<WorkspaceLeafId>;
  /** 点对话里的示例文件：与真实行为一致——编辑器已显示就提亮编辑器，否则滑出临时编辑器。 */
  openFile: () => void;
  show: () => void;
  toggle: () => void;
  /** 画布上按下指针：落在预览之外就收起（模拟失焦）。 */
  onCanvasPointerDown: (target: EventTarget | null) => void;
}

/** 编辑页里临时编辑器预览的开关、提示与「失焦收起」。 */
export function usePeekPreview(
  hidden: ChatPaneHiddenFlags,
  visibleRoot: WorkspaceRenderNode | null,
): PeekPreviewState {
  const { t } = useTranslation("workspace");
  const [requested, setRequested] = useState(false);
  const [flashLeafIds, setFlashLeafIds] = useState<ReadonlySet<WorkspaceLeafId>>(NO_LEAVES);
  const flashTimerRef = useRef<number | null>(null);

  const visibility = resolveChatPaneVisibility(hidden);
  const disabledReason = !visibility.conversation
    ? t("layoutEditor.peekNoConversation")
    : visibility.editor
      ? t("layoutEditor.peekEditorShown")
      : null;
  const open = requested && disabledReason === null;

  const editorLeaves = useMemo(
    () =>
      visibleRoot
        ? collectLeafIds(visibleRoot).filter(
            (leafId) => leafKindOf(leafId) === WORKSPACE_PANE_KIND.EDITOR,
          )
        : [],
    [visibleRoot],
  );

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    [],
  );

  const openFile = useCallback(() => {
    if (disabledReason === null) {
      setRequested(true);
      return;
    }
    if (editorLeaves.length === 0) return;
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    setFlashLeafIds(new Set(editorLeaves));
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashLeafIds(NO_LEAVES);
    }, LAYOUT_FLASH_MS);
  }, [disabledReason, editorLeaves]);

  const show = useCallback(() => {
    if (disabledReason === null) setRequested(true);
  }, [disabledReason]);
  const toggle = useCallback(() => setRequested((current) => !current), []);

  const onCanvasPointerDown = useCallback((target: EventTarget | null) => {
    if (target instanceof Element && target.closest(`[${LAYOUT_PEEK_ATTR}]`)) return;
    setRequested(false);
  }, []);

  return { open, disabledReason, flashLeafIds, openFile, show, toggle, onCanvasPointerDown };
}
