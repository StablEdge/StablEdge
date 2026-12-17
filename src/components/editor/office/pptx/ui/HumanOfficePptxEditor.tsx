import { useRef, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_TEXT_HEX, SLIDE_CANVAS_WIDTH_PX } from "../constants";
import { PptxContextMenu } from "../contextmenu/PptxContextMenu";
import { usePptxContextMenu } from "../contextmenu/usePptxContextMenu";
import type { PptxHistoryControls } from "../history/usePptxHistory";
import { buildSlideRenderItems, type PptxRenderItem } from "../render/pptxShapeTreeRenderer";
import { objectRefOf, objectRefs } from "../editing/pptxMarquee";
import {
  isObjectSelected,
  NO_SELECTION,
  objectsSelection,
  type PptxSelection,
} from "../editing/pptxSelection";
import { pptxSlideReference } from "../../../../../features/office-pptx/selection-toolbar/pptxSelectionReference";
import {
  copyBuiltReference,
  writeBuiltReference,
} from "../../../../../features/office-pptx/selection-toolbar/pptxCopyReference";
import { usePptxSelectionToolbar } from "../../../../../features/office-pptx/selection-toolbar/usePptxSelectionToolbar";
import type { ParagraphRunEdit } from "./PptxParagraphRow";
import { PptxSlideLayers } from "./PptxSlideLayers";
import { PptxSlideRail } from "./PptxSlideRail";
import { docPagingFocusRootProps } from "../../../../../features/editor/doc-key-paging";
import { type PptxModel } from "../model/pptxModel";
import { PptxSelectionOverlay } from "./PptxSelectionOverlay";
import { usePptxCanvasViewport } from "./usePptxCanvasViewport";
import { usePptxObjectSelection } from "./usePptxObjectSelection";
import { usePptxReferToChat } from "./usePptxReferToChat";

interface HumanOfficePptxEditorProps {
  model: PptxModel;
  currentSlideIndex: number;
  selection: PptxSelection;
  zoom: number;
  onSelectSlide: (index: number) => void;
  onSelect: (selection: PptxSelection) => void;
  onZoomChange: (zoom: number) => void;
  path: string;
  workspaceRoot: string | null;
  onCommitParagraph: (
    slideIndex: number,
    shapeId: string,
    paragraphId: string,
    segments: ParagraphRunEdit[],
  ) => void;
  /**
   * 画在当前页画布最上层的内容（例如批注标记）：坐标系是画布的 CSS 像素，随缩放自己换算。
   * 可点的节点要带 `PPTX_CANVAS_CONTROL_ATTR`，否则按下去会被当成点对象 / 起拖框。
   */
  canvasOverlay?: ReactNode;
  /** 缩略图上的角标，见 `PptxSlideThumb` 的 `badge`。 */
  renderSlideBadge?: (slideIndex: number) => ReactNode;
  /**
   * 变了就把当前页整页重画（撤销 / 重做之后）：可编辑文字的 DOM 被浏览器直接改过，
   * model 回到旧值时 React 不会把它改回去，要重建。
   */
  renderEpoch?: number;
  /**
   * 传了就打开 PPT 自己的右键菜单（画布与缩略图）；不传时右键仍交给全局编辑菜单。
   * `history` 给空白处菜单的撤销 / 重做用；批注项从 `PptxCommentsProvider` 取。
   */
  contextMenu?: { history?: PptxHistoryControls };
  /** 传 true 时选中对象 / 拖选文字后弹出选区工具栏（复制、标注、引用到对话、新建对话）。 */
  selectionToolbar?: boolean;
}

/** PPTX 人工编辑画布：左侧幻灯片列表 + 中间可就地编辑、按 run 渲染样式的幻灯片画布。 */
export function HumanOfficePptxEditor({
  model,
  currentSlideIndex,
  selection,
  zoom,
  onSelectSlide,
  onSelect,
  onZoomChange,
  path,
  workspaceRoot,
  onCommitParagraph,
  canvasOverlay,
  renderSlideBadge,
  renderEpoch,
  contextMenu,
  selectionToolbar = false,
}: HumanOfficePptxEditorProps) {
  const { t } = useTranslation("editor");
  const scale = (SLIDE_CANVAS_WIDTH_PX * zoom) / model.slideWidthEmu;
  const canvasWidth = SLIDE_CANVAS_WIDTH_PX * zoom;
  const canvasHeight = model.slideHeightEmu * scale;
  const defaultColor = model.theme.colors.dk1 ?? DEFAULT_TEXT_HEX;
  const { canvasScrollerRef, canvasRef } = usePptxCanvasViewport({
    zoom,
    canvasWidth,
    canvasHeight,
    onZoomChange,
  });

  const slide = model.slides[currentSlideIndex];
  const items = slide ? buildSlideRenderItems(slide, scale, canvasWidth, canvasHeight) : [];
  const selectedItems = items.filter((item) => isObjectSelected(selection, objectRefOf(item)));
  const selectedKeys = new Set(selectedItems.map((item) => item.key));
  const objectSelection = usePptxObjectSelection({
    canvasRef,
    items,
    slideIndex: slide ? slide.index : null,
    selection,
    onSelect,
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const referChat = usePptxReferToChat(path);
  const menu = usePptxContextMenu({
    enabled: contextMenu !== undefined,
    canvasRef,
    items,
    slideIndex: slide ? slide.index : null,
    selection,
    onSelect,
    onSelectSlide,
  });
  const toolbar = usePptxSelectionToolbar({
    enabled: selectionToolbar,
    source: { path, workspaceRoot, t },
    canvasRef,
    scrollRootRef: canvasScrollerRef,
    slide,
    items,
    selectedItems,
    selection,
    onSelect,
  });

  /**
   * 对话引用：选中了对象就只引用它们（定位里带上对象 id），否则引用整页。
   * `referenced` 不传时取当前选区（右键菜单可以只引用正在打字的那个文本框）。
   */
  const slideReference = (referenced: PptxRenderItem[] = selectedItems) =>
    slide ? pptxSlideReference({ path, workspaceRoot, t }, slide, referenced) : null;

  /** Ctrl+C、右键「复制」：借一次 copy 事件写入引用（为什么要借见 copyBuiltReference）。 */
  const copySlideReference = (referenced?: PptxRenderItem[]): boolean =>
    copyBuiltReference(slideReference(referenced));

  /** 右键菜单传了 shapeId 就只引用这个对象；不传（或对象已不在本页）取当前选区。 */
  const referencedOf = (shapeId?: string) => {
    const only = shapeId ? items.filter((item) => objectRefOf(item).shapeId === shapeId) : [];
    return only.length > 0 ? only : undefined;
  };
  const menuActions = {
    copyReference: (shapeId?: string) => {
      copySlideReference(referencedOf(shapeId));
    },
    // 插进当前对话的输入框；没有可写的输入框时退回复制到剪贴板。
    referToChat: (shapeId?: string) => {
      const referenced = referencedOf(shapeId);
      const ref = slideReference(referenced)?.ref ?? null;
      referChat.refer(ref, () => copySlideReference(referenced));
    },
    selectAll: () => {
      if (slide) onSelect(objectsSelection(slide.index, objectRefs(items)));
    },
    clearSelection: () => onSelect(NO_SELECTION),
  };
  const onScrollerMouseDownCapture = (event: MouseEvent<HTMLDivElement>) => {
    menu.onMouseDownCapture(event);
    objectSelection.onMouseDownCapture(event);
  };

  return (
    <>
      <div
        ref={rootRef}
        className="flex h-full min-h-0 outline-none"
        tabIndex={0}
        {...docPagingFocusRootProps}
        onCopy={(event) => {
          // 已由 copySlideReference 在捕获阶段写好，不覆盖。
          if (event.isDefaultPrevented()) return;
          if ((event.target as HTMLElement | null)?.isContentEditable) return;
          const built = slideReference();
          if (!built) return;
          event.preventDefault();
          writeBuiltReference(event.clipboardData, built);
        }}
        onKeyDown={(event) => {
          if (objectSelection.onKeyDown(event)) return;
          if ((!event.ctrlKey && !event.metaKey) || event.key.toLowerCase() !== "c") return;
          if ((event.target as HTMLElement | null)?.isContentEditable) return;
          event.preventDefault();
          copySlideReference();
        }}
      >
        <PptxSlideRail
          model={model}
          currentSlideIndex={currentSlideIndex}
          onSelectSlide={onSelectSlide}
          renderSlideBadge={renderSlideBadge}
          onSlideContextMenu={contextMenu ? menu.onThumbContextMenu : undefined}
        />

        <div className="relative min-h-0 min-w-0 flex-1">
          <div
            ref={canvasScrollerRef}
            className="sd-pane-scroll absolute inset-0 overflow-auto bg-surface-active"
            onMouseDownCapture={onScrollerMouseDownCapture}
            onContextMenu={contextMenu ? menu.onCanvasContextMenu : undefined}
          >
            {slide ? (
              // 放大后画布比视口宽：外层须随内容撑开（w-max），画布不能被 flex 压缩（shrink-0），
              // 居中用 m-auto 而非 justify-center，否则溢出部分落到滚动区左 / 上方之外拖不到。
              <div className="flex min-h-full w-max min-w-full p-6">
                <div
                  ref={canvasRef}
                  data-testid="pptx-canvas"
                  className="relative m-auto shrink-0 bg-white shadow-md ring-1 ring-line"
                  style={{ width: canvasWidth, height: canvasHeight }}
                >
                  <PptxSlideLayers
                    key={renderEpoch}
                    slide={slide}
                    items={items}
                    selectedKeys={selectedKeys}
                    selection={selection}
                    canvasWidth={canvasWidth}
                    canvasHeight={canvasHeight}
                    scale={scale}
                    defaultColor={defaultColor}
                    slideKey={currentSlideIndex}
                    onSelect={onSelect}
                    onCommitParagraph={onCommitParagraph}
                  />
                  {toolbar.canvasLayer}
                  <PptxSelectionOverlay
                    selectedItems={selectedItems}
                    marqueeRef={objectSelection.marqueeRef}
                  />
                  {canvasOverlay}
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-body text-fg-muted">
                {t("office.pptx.emptyDeck")}
              </div>
            )}
          </div>
          {selectedItems.length > 0 && (
            <div
              data-testid="pptx-selected-count"
              className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-surface px-2 py-0.5 text-micro text-fg-secondary"
            >
              {t("office.pptx.selectedCount", { count: selectedItems.length })}
            </div>
          )}
          {referChat.notice}
          {toolbar.overlays}
        </div>
      </div>
      {/* 放在根节点外：菜单里的按键 / 点击不经 React 树冒泡到画布的快捷键和复制处理。 */}
      {contextMenu && (
        <PptxContextMenu
          menu={menu.menu}
          onClose={menu.close}
          rootRef={rootRef}
          actions={menuActions}
          history={contextMenu.history}
        />
      )}
    </>
  );
}
