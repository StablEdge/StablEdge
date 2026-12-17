import { useCallback, useRef, useState } from "react";
import { Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { OfficeOpenExternalButton } from "../../components/editor/office/OfficeOpenExternalButton";
import { ResponsiveToolbar } from "../../shared/ui/toolbar";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { OFFICE_DOC_KIND } from "../office-save/constants";
import { OfficeSaveControls } from "../office-save/OfficeSaveControls";
import { useOfficeEditSession } from "../office-save/useOfficeEditSession";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { DocxFind } from "../office-find/docx";
import {
  DOCX_REVIEW_BALLOON_MODE,
  DOCX_REVIEW_DEFAULT_VIEW,
  DOCX_REVIEW_VIEW,
  type DocxReviewView,
} from "./constants";
import {
  DOCX_HISTORY_ENTRY,
  DOCX_HISTORY_SAVE_LABEL,
  pushDocxHistory,
  syncDocxHistoryOnLoad,
} from "./history/docxHistoryStore";
import { assignDocxKeys } from "./model/docxIdentity";
import { docxBaselineFor, rememberDocxBaseline } from "./model/docxIdentityBaselines";
import { cloneDocxModel, type DocxModel } from "./model/docxModel";
import { buildDocxChangeSet, shouldReloadAfterSave } from "./model/docxRangeSave";
import { useDocxSelectionLayer } from "./selection/useDocxSelectionLayer";
import { DocxPageNumberingContext } from "./ui/docxHeaderFooterLayer";
import { DocxPageRenderer } from "./ui/DocxPageRenderer";
import { DocxZoomControls } from "./ui/DocxZoomControls";
import { useDocxWheelZoom } from "./ui/useDocxWheelZoom";
import { useDocxSectionLayout } from "./ui/useDocxSectionLayout";
import { registerDocxFontFallbacks } from "./ui/docxFontStack";
import { registerDocxFontMetrics } from "./ui/docxLayout";
import { hasReviewContent } from "./ui/review/docxReviewModel";
import { DocxReviewProvider } from "./ui/review/DocxReviewProvider";
import { DocxReviewToolbar } from "./ui/review/DocxReviewToolbar";
import { DocxReviewViewSwitch } from "./ui/review/DocxReviewViewSwitch";
import { DocxRevisionClickLayer } from "./ui/review/DocxRevisionPopover";
import { useDocxReviewEditing } from "./ui/review/useDocxReviewEditing";

interface DocxEditorBodyProps {
  path: string;
  dataUrl: string | null;
}

/**
 * 解析 DOCX；行高计算依赖系统字体真实度量（Word/WPS 的 GDI 规则），必须先注册再渲染。
 * 顶层块 id 换成稳定 key（docxIdentity）：这份字节登记过就用登记的 model 当 hint（撤销 / 重做写回旧字节时
 * key 与撤销栈里的 model 一致），否则用调用方给的 hint（刚写出的新字节：写入前的 model）。外部重载两者都没有，重新发 key。
 */
async function loadDocx(path: string, dataUrl: string, hint: DocxModel | null): Promise<DocxModel> {
  const result = await invokeCmd(CMD.OFFICE_DOCX_INSPECT, {
    request: { path, data_url: dataUrl, thread_id: null },
  });
  registerDocxFontMetrics(result.fontMetrics);
  registerDocxFontFallbacks(result.fontFallbacks, result.latinFontFallbacks);
  return assignDocxKeys(result, docxBaselineFor(path, dataUrl) ?? hint);
}

export function DocxEditorBody({ path, dataUrl }: DocxEditorBodyProps) {
  const { t } = useTranslation("editor");
  const [zoom, setZoom] = useState(1);
  // 修订视图只是本编辑器的显示偏好，不进 store、不写回文档。
  const [reviewView, setReviewView] = useState<DocxReviewView>(DOCX_REVIEW_DEFAULT_VIEW);
  const workspaceRoot = useWorkspaceStore((s) => s.state?.active_workspace?.path ?? null);
  const scrollRootRef = useRef<HTMLDivElement>(null);
  const inspect = useCallback(
    (url: string, hint?: DocxModel | null) => loadDocx(path, url, hint ?? null),
    [path],
  );
  const session = useOfficeEditSession<DocxModel>({
    path,
    kind: OFFICE_DOC_KIND.DOCX,
    dataUrl,
    load: inspect,
    clone: cloneDocxModel,
    buildChangeSet: buildDocxChangeSet,
    noBinaryMessage: t("office.docx.noBinary"),
    // 每份基线字节当时的 key：同一份字节再解析时接回去（docxIdentityBaselines）。
    onBaseline: (baseUrl, baseline) => rememberDocxBaseline(path, baseUrl, baseline),
    onLoaded: (_parsed, loadedDataUrl) => {
      setZoom(1);
      setReviewView(DOCX_REVIEW_DEFAULT_VIEW);
      // 按磁盘重新解析：字节和撤销历史对不上（外部重载、恢复版本、Agent 改过）就清空历史。
      syncDocxHistoryOnLoad(path, loadedDataUrl);
    },
    // 保存点入撤销栈（手动保存与修订操作前的自动保存）：撤销时带回保存前的字节与未保存状态。
    onSaved: (saved) =>
      pushDocxHistory(path, {
        kind: DOCX_HISTORY_ENTRY.WRITE,
        label: DOCX_HISTORY_SAVE_LABEL,
        ...saved,
      }),
    // 修订式编辑、跨段替换保存后按磁盘重新解析（真实修订有 key；段落个数和位置 id 变了）。
    reloadAfterSave: shouldReloadAfterSave,
  });
  const { model, error, pendingCount } = session;
  const review = useDocxReviewEditing(path, session, inspect, model?.revisions);
  const { history } = review;
  const { onKeyDownCapture: onSaveShortcut, ...containerAttrs } = session.containerProps;
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const historyRootRef = history.rootRef;
  const setEditorRoot = useCallback(
    (el: HTMLDivElement | null) => {
      editorRootRef.current = el;
      historyRootRef(el);
    },
    [historyRootRef],
  );
  const selection = useDocxSelectionLayer({
    path,
    workspaceRoot,
    model,
    baseModel: session.original,
    scrollRootRef,
    editorRootRef,
    editing: review.rangeEditing,
    // 文档编辑保护不允许批注（只读）时，选区菜单也不给「新建批注」。
    showNewComment: reviewView !== DOCX_REVIEW_VIEW.ORIGINAL && review.policy.comment,
  });

  // 分节布局：各节的块、页数汇总、第一页奇偶和页码。
  const layout = useDocxSectionLayout(path, model);
  // Ctrl+滚轮缩放页面（以指针为中心），不再落到整个应用的缩放上
  useDocxWheelZoom(scrollRootRef, zoom, setZoom);

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-body text-warning">
          {t("office.docx.parseFailed")}：{error}
        </p>
        <OfficeOpenExternalButton path={path} label={t("office.docx.openSystem")} size="md" />
      </div>
    );
  }

  if (!model) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-body text-fg-muted">
        <Loader2 size={16} className="animate-spin" /> {t("office.docx.loading")}
      </div>
    );
  }

  return (
    <div
      {...containerAttrs}
      ref={setEditorRoot}
      // 点在页面空白处也让焦点留在编辑器内，Ctrl+Z / Ctrl+S 才能生效。
      tabIndex={-1}
      onKeyDownCapture={(event) => {
        history.onKeyDownCapture(event);
        onSaveShortcut(event);
      }}
      onKeyDown={selection.onKeyDown}
      className="flex h-full flex-col outline-none"
    >
      {selection.overlay}
      <ResponsiveToolbar className="shrink-0 gap-2 border-b border-line bg-surface-elevated px-3 py-2">
        <DocxZoomControls zoom={zoom} onZoomChange={setZoom} />
        {hasReviewContent(model) && (
          <DocxReviewViewSwitch value={reviewView} onChange={setReviewView} />
        )}
        <div className="min-w-0 flex-1" />
        {pendingCount > 0 && (
          <span className="text-caption text-warning">{t("office.docx.dirtyBadge")}</span>
        )}
        <OfficeSaveControls
          path={path}
          dirty={session.dirty}
          saving={session.saving}
          saveError={session.saveError}
          onSave={() => void session.save()}
        />
        <OfficeOpenExternalButton path={path} label={t("office.docx.openSystem")} />
      </ResponsiveToolbar>
      <DocxReviewToolbar
        path={path}
        view={reviewView}
        revisions={model.revisions ?? []}
        editing={review.editing}
        onRevisionModeChange={review.setRevisionMode}
        defaultAuthor={review.defaultAuthor}
        onAuthorChange={review.setAuthor}
        notice={review.notice}
        selectionNotice={selection.notice}
        scrollRootRef={scrollRootRef}
        history={history}
      />
      <DocxFind
        comments={model.comments}
        scrollRootRef={scrollRootRef}
        ownerKey={path}
        contentVersion={model}
        selection={selection.controller}
        replacing={review.replacing}
      />
      <div className="relative flex min-h-0 flex-1">
        {selection.batchBar}
        {model.blocks.length === 0 ? (
          <div className="flex h-full flex-1 items-center justify-center text-body text-fg-muted">
            {t("office.docx.emptyDocument")}
          </div>
        ) : (
          <DocxReviewProvider
            model={model}
            view={reviewView}
            balloons={DOCX_REVIEW_BALLOON_MODE}
            editing={review.editing}
          >
            {selection.provide(
              <div
                ref={scrollRootRef}
                className="sd-pane-scroll h-full min-h-0 flex-1 overflow-auto bg-surface-active"
                onMouseDown={selection.onMouseDown}
              >
                <DocxRevisionClickLayer>
                  {/* w-max：页面比栏宽时容器跟着变宽，居中不会把左侧挤到滚不到的地方（U-12）。 */}
                  <div className="flex w-max min-w-full flex-col items-center gap-6 p-6">
                    {layout.sectionViews.map((section, index) => (
                      <DocxPageNumberingContext.Provider
                        key={index}
                        value={layout.pageNumbering[index]!}
                      >
                        <DocxPageRenderer
                          embedded
                          blocks={section.blocks}
                          images={model.images}
                          page={section.page}
                          zoom={zoom}
                          path={path}
                          workspaceRoot={workspaceRoot}
                          blockOffset={section.offset}
                          chrome={section.chrome}
                          firstPageOdd={layout.firstPageOdd[index]}
                          markupFirstPageOdd={layout.markupFirstPageOdd[index]}
                          layoutSettings={model.layoutSettings}
                          onParagraphChange={review.onParagraphChange}
                          onPageCountChange={(count) => layout.onSectionPageCount(index, count)}
                        />
                      </DocxPageNumberingContext.Provider>
                    ))}
                  </div>
                </DocxRevisionClickLayer>
              </div>,
            )}
          </DocxReviewProvider>
        )}
      </div>
    </div>
  );
}
