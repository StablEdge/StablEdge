import { Plus, Redo2, Undo2 } from "../../../shared/ui/icons";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { NamePromptModal } from "../../../components/Layout/projectFiles/NamePromptModal";
import { PREF_KEY_CHAT_WORKSPACE_PROFILES } from "../../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { readCustomLayoutProfiles } from "../../../stores/workspaceLayoutProfiles";
import {
  WORKSPACE_PANE_KIND,
  leafKindOf,
  type WorkspaceLeafId,
} from "../../../stores/workspaceLayoutTree";
import { useLayoutEditStore } from "../layoutEditStore";
import type { BoardSize } from "./boardGeometry";
import {
  LAYOUT_DRAG_GHOST_CLASS,
  LAYOUT_DRAG_GHOST_OFFSET_PX,
  LAYOUT_EDITOR_ICON_BUTTON_CLASS,
  LAYOUT_EDITOR_ICON_SIZE,
  LAYOUT_EDITOR_PADDING_PX,
  LAYOUT_EDITOR_PRIMARY_BUTTON_CLASS,
  LAYOUT_EDITOR_SECONDARY_BUTTON_CLASS,
  LAYOUT_EDITOR_SECTION_GAP_PX,
  LAYOUT_KIND_DOT_CLASS,
  LAYOUT_PRESET_ADD_CLASS,
} from "./constants";
import { isClosablePaneKind } from "./layoutDraftOps";
import { LayoutPresetStrip } from "./LayoutPresetStrip";
import { LayoutTileBoard } from "./LayoutTileBoard";
import { LayoutTray } from "./LayoutTray";
import { ConversationPreviewBody, PeekDockPreview } from "./PeekDockPreview";
import { PeekDockSettingsBar } from "./PeekDockSettingsBar";
import { useBoardMetrics } from "./useBoardMetrics";
import { useLayoutDraft } from "./useLayoutDraft";
import { useLayoutEditorDnd } from "./useLayoutEditorDnd";
import { useLayoutEditorKeys } from "./useLayoutEditorKeys";
import { useLeafLabels } from "./useLeafLabels";
import { usePeekPreview } from "./usePeekPreview";

const isConversation = (leafId: WorkspaceLeafId) =>
  leafKindOf(leafId) === WORKSPACE_PANE_KIND.CONVERSATION;

/**
 * 布局编辑页：盖在对话工作区上。
 *
 * - 顶部：标题、预设横排、另存为预设、撤销 / 重做；
 * - 中间：画布，按草稿比例摆放磁贴，可拖动重排、拖分隔条调比例、点 ✕ 隐藏；
 *   各块按真实最小宽高夹取，放不下的落点直接拦下；
 * - 底部：托盘「未显示：」、临时编辑器设置，以及 恢复默认 ｜ 取消 · 应用。
 *
 * 所有改动先落在草稿上，「应用」或「另存为预设」才写回真实布局；取消与 Esc 直接丢弃草稿。
 */
export function LayoutEditorPage() {
  const { t } = useTranslation("workspace");
  const exit = useLayoutEditStore((s) => s.exit);
  const draft = useLayoutDraft();
  const [naming, setNaming] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const metrics = useBoardMetrics(frameRef, canvasRef);
  const labelOf = useLeafLabels(draft.visibleRoot);
  const { drag, start } = useLayoutEditorDnd(draft, metrics.frame);
  const peek = usePeekPreview(draft.hidden, draft.visibleRoot);
  const { hidePane } = draft;

  useLayoutEditorKeys({
    enabled: !naming,
    onEscape: exit,
    onUndo: draft.undo,
    onRedo: draft.redo,
  });

  const visibleKindCount = Object.values(draft.hidden).filter((value) => !value).length;
  const canClose = useCallback(
    (leafId: WorkspaceLeafId) => isClosablePaneKind(leafKindOf(leafId)) && visibleKindCount > 1,
    [visibleKindCount],
  );

  const bodyOf = (leafId: WorkspaceLeafId): ReactNode =>
    isConversation(leafId) ? <ConversationPreviewBody onOpenFile={peek.openFile} /> : null;

  const wrapTile = (leafId: WorkspaceLeafId, tile: ReactNode, size: BoardSize): ReactNode =>
    isConversation(leafId) ? (
      <PeekDockPreview
        open={peek.open}
        settings={draft.peek}
        size={size}
        scaleX={metrics.scale.x}
        tile={tile}
        onBeginResize={draft.beginResize}
        onResize={draft.setPeekRatio}
      />
    ) : (
      tile
    );

  const apply = () => {
    draft.commit();
    exit();
  };

  const confirmSaveAs = (name: string) => {
    draft.saveAs(name);
    setNaming(false);
    exit();
  };

  // 只为订阅：预设列表变化时重渲，默认名的序号随之更新。
  useUiPreferences((state) => state.values[PREF_KEY_CHAT_WORKSPACE_PROFILES]);
  const nextProfileIndex = readCustomLayoutProfiles(useUiPreferences.getState().values).length + 1;
  const blocked = drag?.target?.type === "tile" && drag.target.blocked;

  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("layoutEdit.enter")}
      data-chat-layout-edit-overlay
      className="absolute inset-0 z-20 flex flex-col bg-surface"
      style={{ padding: LAYOUT_EDITOR_PADDING_PX, gap: LAYOUT_EDITOR_SECTION_GAP_PX }}
    >
      <header className="flex shrink-0 items-center gap-3">
        <h2 className="shrink-0 text-body font-semibold text-fg">{t("layoutEdit.enter")}</h2>
        <LayoutPresetStrip draft={draft} />
        <button type="button" onClick={() => setNaming(true)} className={LAYOUT_PRESET_ADD_CLASS}>
          <Plus size={LAYOUT_EDITOR_ICON_SIZE} />
          {t("layoutEditor.saveAsPreset")}
        </button>
        <div className="flex shrink-0 items-center">
          <button
            type="button"
            onClick={draft.undo}
            disabled={!draft.canUndo}
            aria-label={t("layoutEditor.undo")}
            title={t("layoutEditor.undo")}
            className={LAYOUT_EDITOR_ICON_BUTTON_CLASS}
          >
            <Undo2 size={LAYOUT_EDITOR_ICON_SIZE} />
          </button>
          <button
            type="button"
            onClick={draft.redo}
            disabled={!draft.canRedo}
            aria-label={t("layoutEditor.redo")}
            title={t("layoutEditor.redo")}
            className={LAYOUT_EDITOR_ICON_BUTTON_CLASS}
          >
            <Redo2 size={LAYOUT_EDITOR_ICON_SIZE} />
          </button>
        </div>
      </header>
      <div
        className="relative flex min-h-0 flex-1 rounded-lg bg-app p-2"
        data-layout-canvas
        onPointerDownCapture={(event) => peek.onCanvasPointerDown(event.target)}
      >
        <div ref={canvasRef} className="flex min-h-0 min-w-0 flex-1">
          {draft.visibleRoot ? (
            <LayoutTileBoard
              root={draft.visibleRoot}
              size={metrics.canvas}
              scale={metrics.scale}
              drag={drag}
              flashLeafIds={peek.flashLeafIds}
              labelOf={labelOf}
              canClose={canClose}
              bodyOf={bodyOf}
              wrapTile={wrapTile}
              onTilePointerDown={(event, leafId) =>
                start(event, { type: "tile", leafId }, labelOf(leafId))
              }
              onClose={(leafId) => {
                const kind = leafKindOf(leafId);
                if (isClosablePaneKind(kind)) hidePane(kind);
              }}
              onBeginResize={draft.beginResize}
              onResize={draft.setRatio}
            />
          ) : null}
        </div>
      </div>
      <footer className="flex shrink-0 items-center gap-3">
        <LayoutTray
          hidden={draft.hidden}
          drag={drag}
          dragLabel={drag?.label ?? null}
          onChipPointerDown={(event, kind, label) => start(event, { type: "tray", kind }, label)}
          onRestore={draft.togglePane}
        />
        <PeekDockSettingsBar
          settings={draft.peek}
          previewing={peek.open}
          disabledReason={peek.disabledReason}
          onSideChange={draft.setPeekSide}
          onBeginResize={draft.beginResize}
          onRatioChange={draft.setPeekRatio}
          onTogglePreview={peek.toggle}
          onShowPreview={peek.show}
        />
        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-line" />
        <button
          type="button"
          onClick={draft.reset}
          className={LAYOUT_EDITOR_SECONDARY_BUTTON_CLASS}
        >
          {t("layoutEditor.reset")}
        </button>
        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-line" />
        <button type="button" onClick={exit} className={LAYOUT_EDITOR_SECONDARY_BUTTON_CLASS}>
          {t("layoutEditor.cancel")}
        </button>
        <button type="button" onClick={apply} className={LAYOUT_EDITOR_PRIMARY_BUTTON_CLASS}>
          {t("layoutEditor.apply")}
        </button>
      </footer>
      {drag &&
        createPortal(
          <div
            className={LAYOUT_DRAG_GHOST_CLASS}
            style={{
              left: drag.x + LAYOUT_DRAG_GHOST_OFFSET_PX,
              top: drag.y + LAYOUT_DRAG_GHOST_OFFSET_PX,
            }}
          >
            <span aria-hidden="true" className={LAYOUT_KIND_DOT_CLASS} />
            {drag.label}
            {blocked && <span className="text-fg-muted">{t("layoutEditor.dropTooSmall")}</span>}
          </div>,
          document.body,
        )}
      {naming && (
        <NamePromptModal
          title={t("layoutPreset.saveTitle")}
          placeholder={t("layoutPreset.savePlaceholder")}
          initial={t("layoutPreset.defaultName", { index: nextProfileIndex })}
          onConfirm={confirmSaveAs}
          onCancel={() => setNaming(false)}
        />
      )}
    </div>
  );
}
