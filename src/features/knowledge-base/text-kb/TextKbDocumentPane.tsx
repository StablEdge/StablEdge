/**
 * 右侧文档区。阅读模式用与编辑器预览相同的 Markdown 渲染，并带个人备注（只存本机）；
 * 原生文档在有编辑权限时可切到编辑模式。上传的文件只读，展示服务端抽取的正文。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Info, Loader2, Pencil } from "../../../shared/ui/icons";
import { getDocumentMarkdown, getStorageObjectDetail } from "../../../api/storageDocumentContent";
import { getDocumentsTextPack } from "../../../api/storageDocumentsApi";
import { MarkdownPreview } from "../../../components/editor/previews/MarkdownPreview";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import {
  joinAnnotations,
  splitAnnotations,
} from "../../editor/markdown-annotations/annotationFormat";
import { readKbAnnotations, writeKbAnnotations } from "./kbAnnotationStorage";
import { isNativeDocument } from "./textKbData";
import { TextKbDocEditor, type TextKbEditorApi } from "./TextKbDocEditor";
import type { TextKbSelection, TextKbTreeModel } from "./useTextKbTree";

const ICON_SIZE = 14;
const HEADER_BUTTON =
  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";

type Body = { state: "loading" } | { state: "ready"; markdown: string } | { state: "unavailable" };

interface EditSession {
  markdown: string;
  contentUpdatedAt: string | null;
}

interface Props {
  tree: TextKbTreeModel;
  selection: TextKbSelection;
  onError: (error: unknown) => void;
}

async function loadUploadedText(uuid: string): Promise<string | null> {
  const pack = await getDocumentsTextPack([uuid]);
  return pack.items.find((item) => item.object_uuid === uuid)?.content_text ?? null;
}

export function TextKbDocumentPane({ tree, selection, onError }: Props) {
  const { t } = useTranslation("kb");
  const { kb, doc } = selection;
  const native = isNativeDocument(doc);
  const [body, setBody] = useState<Body>({ state: "loading" });
  // 备注存在本机存储里，写入后靠这个计数触发重新渲染。
  const [, bumpAnnotations] = useState(0);
  // 大文档分块渲染完时计数 +1，让下方「滚到标题」在文末标题也渲染出来后再定位一次。
  const [revealedCount, bumpRevealed] = useState(0);
  const [editing, setEditing] = useState<EditSession | null>(null);
  const [entering, setEntering] = useState(false);
  const editorApi = useRef<TextKbEditorApi | null>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const { loadMarkdown } = tree;
  // 改名 / 移动只换了对象信息，不该重新加载正文或打断编辑：加载只跟着 uuid 走。
  const docRef = useRef(doc);
  docRef.current = doc;

  useEffect(() => {
    let cancelled = false;
    setEditing(null);
    setBody({ state: "loading" });
    const current = docRef.current;
    const load = native ? loadMarkdown(current) : loadUploadedText(current.uuid);
    load
      .then((markdown) => {
        if (!cancelled)
          setBody(markdown === null ? { state: "unavailable" } : { state: "ready", markdown });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setBody({ state: "unavailable" });
        onError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [doc.uuid, native, loadMarkdown, onError]);

  // 目录或搜索点了某个章节：渲染完成后滚到对应标题（标题序号由 MarkdownPreview 标注）。
  useLayoutEffect(() => {
    if (body.state !== "ready" || editing || selection.headingIndex === null) return;
    const frame = requestAnimationFrame(() => {
      readerRef.current
        ?.querySelector<HTMLElement>(`[data-markdown-heading-index="${selection.headingIndex}"]`)
        ?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [body, editing, selection.headingIndex, selection.nonce, revealedCount]);

  const startEditing = async () => {
    setEntering(true);
    try {
      // 不用阅读时的缓存。顺序不能反（§5.2）：先取 content_updated_at 再读正文，
      // 否则可能拿旧正文配新版本，提交时不报冲突而覆盖他人修改。
      const detail = await getStorageObjectDetail(doc.uuid);
      const markdown = await getDocumentMarkdown(doc.uuid);
      tree.rememberMarkdown(doc.uuid, markdown);
      setBody({ state: "ready", markdown });
      setEditing({ markdown, contentUpdatedAt: detail.content_updated_at ?? null });
    } catch (error) {
      onError(error);
    } finally {
      setEntering(false);
    }
  };

  const finishEditing = async () => {
    const result = await editorApi.current?.flush();
    // 冲突待处理或保存失败时留在编辑里：退出会丢掉还没写进云端的修改。
    if (result === "conflict" || result === "error") return;
    setEditing(null);
  };

  const onSaved = useCallback(
    (markdown: string) => {
      tree.rememberMarkdown(doc.uuid, markdown);
      setBody({ state: "ready", markdown });
    },
    [tree, doc.uuid],
  );

  const onReady = useCallback((api: TextKbEditorApi) => {
    editorApi.current = api;
  }, []);

  const readerContent =
    body.state === "ready" ? joinAnnotations(body.markdown, readKbAnnotations(doc.uuid)) : "";

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface" aria-label={doc.name}>
      <header className="flex items-center gap-2 border-b border-line px-4 py-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-caption text-fg-subtle">{kb.name}</div>
          <h2 className="truncate text-subtitle font-semibold text-fg" title={doc.name}>
            {doc.name}
          </h2>
        </div>
        {!native ? (
          <span className="text-caption text-fg-subtle">{t("text.doc.uploadedReadOnly")}</span>
        ) : editing ? (
          <button type="button" className={HEADER_BUTTON} onClick={() => void finishEditing()}>
            <Check size={ICON_SIZE} />
            {t("text.doc.done")}
          </button>
        ) : doc.capabilities.can_update ? (
          <button
            type="button"
            className={HEADER_BUTTON}
            disabled={entering || body.state === "loading"}
            onClick={() => void startEditing()}
          >
            {entering ? (
              <Loader2 size={ICON_SIZE} className="animate-spin" />
            ) : (
              <Pencil size={ICON_SIZE} />
            )}
            {t("text.doc.edit")}
          </button>
        ) : (
          <span className="text-caption text-fg-subtle">{t("text.doc.readOnly")}</span>
        )}
      </header>
      {tree.indexInfo.get(doc.uuid)?.indexTruncated ? (
        <InlineAlert tone="info" role="note" className="mx-4 mt-2" icon={<Info size={ICON_SIZE} />}>
          {t("text.doc.indexTruncated")}
        </InlineAlert>
      ) : null}
      {editing ? (
        <TextKbDocEditor
          key={doc.uuid}
          kb={kb}
          doc={doc}
          initialMarkdown={editing.markdown}
          initialContentUpdatedAt={editing.contentUpdatedAt}
          onSaved={onSaved}
          onSavedAs={(created) => {
            void tree.reloadKb(kb.uuid).then((list) => {
              const next = list?.items.find((item) => item.uuid === created.uuid);
              if (next) tree.openDoc(kb, next);
            });
          }}
          onError={onError}
          onReady={onReady}
        />
      ) : body.state === "loading" ? (
        <div className="flex flex-1 items-center justify-center text-fg-subtle">
          <Loader2 size={ICON_SIZE} className="animate-spin" aria-label={t("text.doc.loading")} />
        </div>
      ) : body.state === "unavailable" ? (
        <p className="p-6 text-center text-caption text-fg-subtle">{t("text.doc.unavailable")}</p>
      ) : native && body.markdown.trim() === "" ? (
        <p className="p-6 text-center text-caption text-fg-subtle">{t("text.doc.empty")}</p>
      ) : (
        <div ref={readerRef} className="min-h-0 flex-1">
          <MarkdownPreview
            content={readerContent}
            path={`${kb.name}/${doc.name}`}
            onRevealComplete={() => bumpRevealed((count) => count + 1)}
            onContentChange={(content) => {
              writeKbAnnotations(doc.uuid, splitAnnotations(content).annotations);
              bumpAnnotations((v) => v + 1);
            }}
          />
        </div>
      )}
    </section>
  );
}
