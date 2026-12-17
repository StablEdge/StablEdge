import { ExternalLink, Globe, Pin, Save, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../stores/chatStore";
import {
  useEditorStore,
  type BrowserEditorTab,
  type EditorTab,
  type FileEditorTab,
} from "../../stores/editorStore";
import { isBrowserTab, isFileTab } from "../../stores/editorTabs";
import { EditorBody } from "../../components/editor/EditorBody";
import { PreviewSplitPanel } from "../editor/preview-split/PreviewSplitPanel";
import { canShowPreviewSplit } from "../editor/preview-split/previewSplitLayout";
import { BrowserToolbar } from "../../components/editor/BrowserToolbar";
import { BrowserTabBody } from "../../components/editor/BrowserTabBody";
import { BrowserAgentActingSlot } from "../browser-agent/BrowserAgentActingBar";
import { canPreview } from "../../components/editor/constants";
import { FileViewControls } from "../../components/editor/FileViewControls";
import { previewHtmlInBrowserTab } from "../../components/editor/htmlOpen";
import { FileIcon } from "../../components/fileIcons/FileIcon";
import { EDITOR_TAB_BAR_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import {
  FILE_VIEW_MODE,
  setFileViewMode,
  useFileViewMode,
} from "../../stores/filePreviewModeStore";
import { closePeek, pinPeek, showEditorPane } from "./chatPeekStore";

function PeekFileBody({ tab, settled }: { tab: FileEditorTab; settled: boolean }) {
  const setContent = useEditorStore((s) => s.setContent);
  const save = useEditorStore((s) => s.save);
  const content = useEditorStore((s) => s.documentContentByPath[tab.path]);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const previewable = canPreview(tab.path);
  const viewMode = useFileViewMode(tab.path);
  const previewing = viewMode !== FILE_VIEW_MODE.CODE;
  const documentTab = content === undefined ? tab : { ...tab, content };
  const bodyProps = {
    tab: documentTab,
    threadId: activeThreadId,
    onChange: (value: string) => setContent(tab.path, value),
    onSave: () => void save(tab.path),
    onSelectionCharsChange: () => undefined,
  };
  // 预览窗本来就窄：并排照常开放，宽度不足时由面板自己退成单栏。
  const split = viewMode === FILE_VIEW_MODE.SPLIT && canShowPreviewSplit(documentTab);
  const body = split ? (
    <PreviewSplitPanel {...bodyProps} />
  ) : (
    <EditorBody {...bodyProps} preview={previewable && previewing} />
  );

  return (
    <>
      {previewable && (
        <div className="flex items-center justify-end gap-1 border-b border-line px-2 py-1">
          <FileViewControls
            path={tab.path}
            mode={viewMode}
            onModeChange={(mode) => setFileViewMode(tab.path, mode)}
            onPreviewInBrowserTab={() => {
              showEditorPane();
              previewHtmlInBrowserTab(tab.path, tab.name);
            }}
          />
        </div>
      )}
      {/* 与网页标签一样等入场动画结束再挂：大 Markdown 预览同步渲染会和划入动画抢主线程。 */}
      <div className="min-h-0 flex-1">{settled ? body : null}</div>
    </>
  );
}

function PeekWebBody({ tab, settled }: { tab: BrowserEditorTab; settled: boolean }) {
  return (
    <>
      <BrowserToolbar tab={tab} />
      {/* 原生 WebView 不随 CSS 动画移动，入场动画结束后再挂，免得它停在半路的位置。 */}
      <div className="min-h-0 flex-1">
        {settled ? (
          <BrowserAgentActingSlot tab={tab}>
            <BrowserTabBody tab={tab} />
          </BrowserAgentActingSlot>
        ) : null}
      </div>
    </>
  );
}

function PeekHeader({ tab }: { tab: EditorTab }) {
  const { t } = useTranslation("workspace");
  const { t: te } = useTranslation("editor");
  const save = useEditorStore((s) => s.save);
  const openExternal = useEditorStore((s) => s.openBrowserExternal);
  const file = isFileTab(tab) ? tab : null;
  const web = isBrowserTab(tab) ? tab : null;
  const title = file ? file.name : (web?.title ?? "");
  const subtitle = file ? file.path : (web?.url ?? "");

  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pl-3 pr-1">
      {file ? (
        <FileIcon fileName={file.name} />
      ) : (
        <Globe size={14} className="shrink-0 text-fg-muted" />
      )}
      <div className="flex min-w-0 flex-1 items-baseline gap-2" title={subtitle}>
        <span className="truncate text-body text-fg">{title}</span>
        {file?.dirty ? (
          <span
            className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-brand-500"
            title={te("file.dirtyHint")}
          />
        ) : null}
        <span className="min-w-0 truncate text-caption text-fg-muted">{subtitle}</span>
      </div>
      {file && file.dirty && !file.readOnly ? (
        <button
          type="button"
          onClick={() => void save(file.path)}
          disabled={file.saving}
          className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
          title={file.saving ? te("file.saving") : te("file.save")}
          aria-label={te("file.save")}
        >
          <Save size={14} />
        </button>
      ) : null}
      {web ? (
        <button
          type="button"
          onClick={() => openExternal(web.id)}
          className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
          title={te("browser.openExternal")}
          aria-label={te("browser.openExternal")}
        >
          <ExternalLink size={14} />
        </button>
      ) : null}
      <button
        type="button"
        onClick={pinPeek}
        className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
        title={t("peek.pin")}
        aria-label={t("peek.pin")}
      >
        <Pin size={14} />
      </button>
      <button
        type="button"
        onClick={closePeek}
        className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
        title={t("peek.close")}
        aria-label={t("peek.close")}
      >
        <X size={14} />
      </button>
    </div>
  );
}

/** 预览窗的标题条与内容；承载标签来自编辑器 store，这里只负责摆放。 */
export function ChatPeekPanel({ tab, settled }: { tab: EditorTab; settled: boolean }) {
  return (
    <>
      <PeekHeader tab={tab} />
      {isFileTab(tab) ? <PeekFileBody key={tab.path} tab={tab} settled={settled} /> : null}
      {isBrowserTab(tab) ? <PeekWebBody tab={tab} settled={settled} /> : null}
    </>
  );
}
