import { useCallback, useState } from "react";
import { Loader2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DocxEditorBody } from "../../../features/office-docx/DocxEditorBody";
import { DOCX_EXT } from "../../../features/office-docx/constants";
import { XlsxEditorBody } from "../../../features/office-xlsx/XlsxEditorBody";
import { XLSX_EXT } from "../../../features/office-xlsx/constants";
import { SLIDE_ZOOM_MAX, SLIDE_ZOOM_MIN, SLIDE_ZOOM_STEP } from "./pptx/constants";
import { parsePptxFromDataUrl, type PptxModel } from "./pptx/model/pptxModel";
import type { PptxShapeStyle } from "./pptx/model/pptxModelSelectors";
import { buildPptxChangeSet } from "./pptx/editing/pptxChangeSet";
import { commitParagraph, type ParagraphRunEdit } from "./pptx/editing/pptxCommit";
import {
  NO_SELECTION,
  primarySelectedShapeId,
  type PptxSelection,
} from "./pptx/editing/pptxSelection";
import { applySelectionStyle, selectionEffectiveStyle } from "./pptx/editing/pptxSelectionStyle";
import { PptxHistoryNoticeBar } from "./pptx/history/PptxHistoryNoticeBar";
import { pushPptxSavePoint, syncPptxHistoryOnLoad } from "./pptx/history/pptxHistoryStore";
import { usePptxHistory } from "./pptx/history/usePptxHistory";
import { HumanOfficePptxEditor } from "./pptx/ui/HumanOfficePptxEditor";
import { OfficeRibbon, type StylePatch } from "./pptx/ui/OfficeRibbon";
import { PptxHistoryButtons } from "./pptx/ui/PptxHistoryButtons";
import { PptxCommentMarkers } from "./pptx/comments/PptxCommentMarkers";
import { PptxCommentRibbonGroup } from "./pptx/comments/PptxCommentRibbonGroup";
import { PptxCommentSlideBadge } from "./pptx/comments/PptxCommentSlideBadge";
import { PptxCommentsPane } from "./pptx/comments/PptxCommentsPane";
import { PptxCommentsProvider } from "./pptx/comments/pptxCommentsContext";
import { usePptxCommentHistory } from "./pptx/comments/usePptxCommentHistory";
import { usePptxCommentsController } from "./pptx/comments/usePptxCommentsController";
import { OfficeOpenExternalButton } from "./OfficeOpenExternalButton";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { OFFICE_DOC_KIND } from "../../../features/office-save/constants";
import { OfficeSaveControls } from "../../../features/office-save/OfficeSaveControls";
import { useOfficeEditSession } from "../../../features/office-save/useOfficeEditSession";
import { PAGE_STEP, useDocPageNavigation } from "../../../features/editor/doc-key-paging";
import { OfficeFindBar } from "../../../features/office-find";
import {
  PptxFindCanvasLayer,
  PptxFindNotesBar,
  PptxFindSlideBadge,
  usePptxFind,
} from "../../../features/office-find/pptx";

/** PPTX 模型不可变更新（每次编辑都生成新对象），original 与 model 共享引用即可。 */
const keepPptxModel = (model: PptxModel): PptxModel => model;
/** 拖取色器时颜色连续变化：这些改动并成一步撤销。 */
const COLOR_MERGE_KEY = "color";

interface OfficeEditorBodyProps {
  path: string;
  name: string;
  dataUrl: string | null;
  byteSize: number;
}

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function OfficeEditorBody(props: OfficeEditorBodyProps) {
  if (extensionOf(props.path) === DOCX_EXT) {
    return <DocxEditorBody path={props.path} dataUrl={props.dataUrl} />;
  }
  if (extensionOf(props.path) === XLSX_EXT) {
    return <XlsxEditorBody path={props.path} dataUrl={props.dataUrl} />;
  }
  return <PptxOfficeEditorBody {...props} />;
}

/**
 * Office 文件编辑容器（PPTX）：解析 → 人工编辑画布 → 变更归一 → 人工保存。
 * 未保存标记、切标签草稿、Ctrl+S 与保存见 `useOfficeEditSession`。
 */
function PptxOfficeEditorBody({ path, dataUrl }: OfficeEditorBodyProps) {
  const { t } = useTranslation("editor");
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [selection, setSelection] = useState<PptxSelection>(NO_SELECTION);
  const [zoom, setZoom] = useState(1);
  const workspaceRoot = useWorkspaceStore((s) => s.state?.active_workspace?.path ?? null);
  const session = useOfficeEditSession<PptxModel>({
    path,
    kind: OFFICE_DOC_KIND.PPTX,
    dataUrl,
    load: parsePptxFromDataUrl,
    clone: keepPptxModel,
    buildChangeSet: buildPptxChangeSet,
    noBinaryMessage: t("office.pptx.noBinary"),
    onLoaded: (_parsed, loadedDataUrl) => {
      setCurrentSlideIndex(0);
      setSelection(NO_SELECTION);
      setZoom(1);
      // 按磁盘重新解析：字节和撤销历史对不上（外部重载、恢复版本、Agent 改过）就清空历史。
      syncPptxHistoryOnLoad(path, loadedDataUrl);
    },
    // 保存点入撤销栈：保存之前的改动不能再直接撤（要把文件写回去，后续再接）。
    onSaved: (saved) => pushPptxSavePoint(path, saved),
  });
  const { model, error, pendingCount } = session;
  // 翻页入口（键盘 / 悬停、ribbon、缩略图）都经 goToSlide：换页清空选区。
  const goToSlide = useCallback((index: number) => {
    setCurrentSlideIndex(index);
    setSelection(NO_SELECTION);
  }, []);
  const count = model?.slides.length ?? 0;
  const paging = useDocPageNavigation({ current: currentSlideIndex, count, goTo: goToSlide });
  // 撤销 / 重做的改动不在当前页时翻过去；就在当前页则保留选区。
  const history = usePptxHistory(path, session, (slideIndex) => {
    if (slideIndex !== currentSlideIndex) goToSlide(slideIndex);
  });
  const { edit } = history;
  const { onKeyDownCapture: onSaveShortcut, ...containerAttrs } = session.containerProps;
  const selectedShapeId = useCallback(() => primarySelectedShapeId(selection), [selection]);
  // 批注立即写盘（不进待保存修改），与撤销 / 重做共用文件锁，写完整份入撤销栈。
  const commentHistory = usePptxCommentHistory(path);
  const comments = usePptxCommentsController({
    path,
    model,
    session,
    currentSlideIndex,
    goToSlide,
    selectedShapeId,
    history: commentHistory,
  });
  const find = usePptxFind({
    model,
    baseDataUrl: session.baseDataUrl,
    currentSlideIndex,
    goToSlide,
    rootRef: paging.containerRef,
    edit,
    editBusy: history.busy || session.saving,
  });

  const onCommitParagraph = useCallback(
    (slideIndex: number, shapeId: string, paragraphId: string, segments: ParagraphRunEdit[]) => {
      edit(slideIndex, (prev) => commitParagraph(prev, slideIndex, shapeId, paragraphId, segments));
    },
    [edit],
  );

  const onSetStyle = useCallback(
    (patch: StylePatch) => {
      if (selection.kind === "none") return;
      const mergeKey = patch.colorHex === undefined ? undefined : COLOR_MERGE_KEY;
      edit(selection.slideIndex, (prev) => applySelectionStyle(prev, selection, patch), mergeKey);
    },
    [selection, edit],
  );

  const setClampedZoom = useCallback((next: number) => {
    setZoom(Math.min(SLIDE_ZOOM_MAX, Math.max(SLIDE_ZOOM_MIN, next)));
  }, []);

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-body text-warning">
          {t("office.pptx.parseFailed")}：{error}
        </p>
        <OfficeOpenExternalButton path={path} label={t("office.pptx.openSystem")} size="md" />
      </div>
    );
  }

  if (!model) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-body text-fg-muted">
        <Loader2 size={16} className="animate-spin" /> {t("office.pptx.loading")}
      </div>
    );
  }

  const selectionStyle: PptxShapeStyle | null = selectionEffectiveStyle(model, selection);

  return (
    <PptxCommentsProvider value={comments}>
      <div
        {...containerAttrs}
        ref={paging.containerRef}
        className="flex h-full flex-col"
        onKeyDownCapture={(event) => {
          onSaveShortcut(event);
          history.onKeyDownCapture(event);
        }}
      >
        <OfficeRibbon
          leadingGroups={<PptxHistoryButtons history={history} />}
          currentSlideIndex={currentSlideIndex}
          slideCount={model.slides.length}
          selectionStyle={selectionStyle}
          zoom={zoom}
          dirty={pendingCount > 0}
          pendingCount={pendingCount}
          path={path}
          onPrevSlide={() => paging.step(PAGE_STEP.PREV)}
          onNextSlide={() => paging.step(PAGE_STEP.NEXT)}
          onSetStyle={onSetStyle}
          onZoomIn={() => setClampedZoom(zoom + SLIDE_ZOOM_STEP)}
          onZoomOut={() => setClampedZoom(zoom - SLIDE_ZOOM_STEP)}
          onZoomReset={() => setClampedZoom(1)}
          extraGroups={<PptxCommentRibbonGroup />}
          saveControls={
            <OfficeSaveControls
              path={path}
              dirty={session.dirty}
              saving={session.saving}
              saveError={session.saveError}
              onSave={() => void session.save()}
            />
          }
        />
        <div className="flex min-h-0 flex-1">
          {/* 撤销的 beforeinput 监听只挂在画布一侧：批注栏输入框的原生撤销不被接管。 */}
          <div ref={history.rootRef} className="relative min-w-0 flex-1">
            <HumanOfficePptxEditor
              model={model}
              renderEpoch={history.epoch}
              contextMenu={{ history }}
              selectionToolbar
              currentSlideIndex={currentSlideIndex}
              selection={selection}
              zoom={zoom}
              path={path}
              workspaceRoot={workspaceRoot}
              onSelectSlide={goToSlide}
              onSelect={setSelection}
              onZoomChange={setClampedZoom}
              onCommitParagraph={onCommitParagraph}
              canvasOverlay={
                <>
                  <PptxFindCanvasLayer find={find} slideIndex={currentSlideIndex} ownerKey={path} />
                  <PptxCommentMarkers slideIndex={currentSlideIndex} />
                </>
              }
              renderSlideBadge={(index) => (
                <>
                  <PptxFindSlideBadge find={find} slideIndex={index} />
                  <PptxCommentSlideBadge slideIndex={index} />
                </>
              )}
            />
            <OfficeFindBar {...find.bar} />
            <PptxHistoryNoticeBar notice={history.notice} onDismiss={history.dismissNotice} />
          </div>
          <PptxCommentsPane />
        </div>
        <PptxFindNotesBar find={find} slideIndex={currentSlideIndex} ownerKey={path} />
      </div>
    </PptxCommentsProvider>
  );
}
