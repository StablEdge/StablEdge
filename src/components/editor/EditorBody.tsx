import { Suspense, useEffect } from "react";
import { Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore, type FileEditorTab } from "../../stores/editorStore";
import { lazyWithRetry } from "../../utils/lazyWithRetry";
import { MarkdownPreview } from "./previews/MarkdownPreview";
import { CsvTable } from "./previews/CsvTable";
import { HtmlPreview } from "./previews/HtmlPreview";
import { canPreviewInBrowser, EDITOR_TAB_DEFERRED } from "./constants";
import { ImagePreview } from "./previews/ImagePreview";
import { SvgPreview } from "./previews/SvgPreview";
import { isSvgPath } from "./previews/svgPreviewSource";
import { PdfPreview } from "./previews/PdfPreview";
import { OfficeEditorBody } from "./office/OfficeEditorBody";
import { UnsupportedFileHint } from "./UnsupportedFileHint";
import { openLimitBytes } from "./fileKind";
import { formatBytes } from "../../shared/format/bytes";
import { PluginEditorSlot } from "../../features/plugin-editors/PluginEditorSlot";

// Monaco 体量大，懒加载拆独立 chunk：仅打开可编辑文本时才拉取。
const MonacoEditor = lazyWithRetry(() =>
  import("./MonacoEditor").then((m) => ({ default: m.MonacoEditor })),
);

function CenteredHint({ text }: { text: string }) {
  return (
    <div className="h-full flex items-center justify-center text-body text-fg-muted">{text}</div>
  );
}

function Spinner() {
  return (
    <div className="h-full flex items-center justify-center">
      <Loader2 size={18} className="animate-spin text-fg-muted" />
    </div>
  );
}

/**
 * 启动恢复出、尚未读内容的标签。auto：挂载即加载（只有真正被看到的标签才会渲染到这里）；
 * manual：上次恢复中途闪退后的安全模式，等用户确认再读。
 */
function DeferredFileBody({ tab }: { tab: FileEditorTab }) {
  const { t } = useTranslation("editor");
  const ensureLoaded = useEditorStore((s) => s.ensureLoaded);
  const auto = tab.deferred === EDITOR_TAB_DEFERRED.AUTO;

  useEffect(() => {
    if (auto) void ensureLoaded(tab.path);
  }, [auto, ensureLoaded, tab.path]);

  if (auto) return <Spinner />;
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
      <span className="text-body text-fg-muted">{t("file.deferredManualHint")}</span>
      <button
        type="button"
        onClick={() => void ensureLoaded(tab.path)}
        className="rounded-lg bg-brand px-3 py-1.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-hover"
      >
        {t("file.loadDeferred")}
      </button>
    </div>
  );
}

interface EditorBodyProps {
  /** 文件标签主体；浏览器标签由 `FileEditorPanel` 直接渲染 `BrowserTabBody`。 */
  tab: FileEditorTab;
  /** 预览开关（仅 markdown / csv / html / svg 有意义）。 */
  preview: boolean;
  /** 当前对话；行号槽按它的改动基线显示可保留 / 撤销的红绿块。 */
  threadId: string | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onSelectionCharsChange: (count: number) => void;
}

/** 按文件类型渲染编辑器主体：编辑器 / 预览 / 图片 / 不支持 / 加载 / 错误。 */
export function EditorBody({
  tab,
  preview,
  threadId,
  onChange,
  onSave,
  onSelectionCharsChange,
}: EditorBodyProps) {
  const { t } = useTranslation("editor");

  if (tab.loading) return <Spinner />;
  if (tab.deferred) return <DeferredFileBody tab={tab} />;
  if (tab.error) return <CenteredHint text={`${t("file.loadFailed")}：${tab.error}`} />;
  if (tab.oversized) {
    const limit = openLimitBytes(tab.fileKind) ?? 0;
    return (
      <CenteredHint
        text={t("file.tooLargeToOpen", {
          size: formatBytes(tab.byteSize),
          limit: formatBytes(limit),
        })}
      />
    );
  }
  // 插件编辑器先于按类型渲染：它接管的往往正是内置不支持的格式。这里只放占位槽，
  // iframe 住在保活层里，切走只隐藏。
  if (tab.pluginEditor) return <PluginEditorSlot tab={tab} />;
  if (tab.fileKind === "unsupported") {
    return <UnsupportedFileHint path={tab.path} text={t("file.binaryUnsupported")} />;
  }
  if (tab.fileKind === "image") {
    return tab.dataUrl ? (
      <ImagePreview dataUrl={tab.dataUrl} name={tab.name} path={tab.path} threadId={threadId} />
    ) : (
      <CenteredHint text={t("file.binaryUnsupported")} />
    );
  }
  if (tab.fileKind === "pdf") {
    return tab.dataUrl ? (
      <PdfPreview dataUrl={tab.dataUrl} name={tab.name} />
    ) : (
      <CenteredHint text={t("file.binaryUnsupported")} />
    );
  }
  if (tab.fileKind === "office") {
    return (
      <OfficeEditorBody
        path={tab.path}
        name={tab.name}
        dataUrl={tab.dataUrl}
        byteSize={tab.byteSize}
      />
    );
  }

  if (preview) {
    if (canPreviewInBrowser(tab.path))
      return (
        <HtmlPreview
          path={tab.path}
          content={tab.content}
          diskContent={tab.original}
          dirty={tab.dirty}
        />
      );
    if (isSvgPath(tab.path)) {
      return (
        <SvgPreview content={tab.content} path={tab.path} name={tab.name} threadId={threadId} />
      );
    }
    const isCsv = /\.(csv|tsv)$/i.test(tab.path);
    if (isCsv) return <CsvTable content={tab.content} />;
    // 备注写回文件末尾。原本就有未保存修改时只更新缓冲区，不替用户把那些修改一并存盘。
    const onAnnotate = tab.readOnly
      ? undefined
      : (next: string) => {
          onChange(next);
          if (!tab.dirty) onSave();
        };
    return (
      <MarkdownPreview
        content={tab.content}
        path={tab.path}
        onContentChange={onAnnotate}
        dirty={tab.dirty}
      />
    );
  }

  return (
    <Suspense fallback={<Spinner />}>
      <MonacoEditor
        path={tab.path}
        value={tab.content}
        readOnly={tab.readOnly}
        threadId={threadId}
        onChange={onChange}
        onSave={onSave}
        onSelectionCharsChange={onSelectionCharsChange}
      />
    </Suspense>
  );
}
