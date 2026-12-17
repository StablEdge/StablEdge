/** 编辑模式：分块编辑器 + 自动保存 + 冲突处理。离开（切换文档、退出编辑）时立即保存未存的修改。 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StorageObject } from "../../../api/storageApi";
import { BlockEditor } from "./editor/BlockEditor";
import { TextKbConflictDialog } from "./TextKbConflictDialog";
import { useDocumentSave, type SaveStatus } from "./useDocumentSave";

export interface TextKbDocEditorProps {
  kb: StorageObject;
  doc: StorageObject;
  /** 进入编辑时重新读取的正文与正文版本（`content_updated_at`），作为写入前提。 */
  initialMarkdown: string;
  initialContentUpdatedAt: string | null;
  onSaved: (markdown: string) => void;
  onSavedAs: (created: { uuid: string; name: string }) => void;
  onError: (error: unknown) => void;
  /** 父组件拿到 flush，用于「完成」按钮先保存、按保存结果决定是否退出。 */
  onReady: (api: TextKbEditorApi) => void;
}

export interface TextKbEditorApi {
  flush: () => Promise<SaveStatus>;
}

const STATUS_KEY = {
  idle: "text.save.idle",
  dirty: "text.save.dirty",
  saving: "text.save.saving",
  saved: "text.save.saved",
  conflict: "text.save.conflict",
  error: "text.save.error",
} as const satisfies Record<SaveStatus, string>;

const STATUS_TONE: Record<SaveStatus, string> = {
  idle: "text-fg-subtle",
  dirty: "text-fg-subtle",
  saving: "text-fg-subtle",
  saved: "text-fg-subtle",
  conflict: "text-warning",
  error: "text-danger",
};

export function TextKbDocEditor(props: TextKbDocEditorProps) {
  const { t } = useTranslation("kb");
  const [content, setContent] = useState({ markdown: props.initialMarkdown, key: 0 });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [resolving, setResolving] = useState(false);
  const save = useDocumentSave({
    kb: props.kb,
    doc: props.doc,
    initialMarkdown: props.initialMarkdown,
    initialContentUpdatedAt: props.initialContentUpdatedAt,
    onSaved: props.onSaved,
    onReplaced: (markdown) => {
      props.onSaved(markdown);
      setContent((current) => ({ markdown, key: current.key + 1 }));
    },
    onSavedAs: props.onSavedAs,
    onError: props.onError,
    saveAsName: (name, n) => t("text.save.saveAsName", { name, n }),
  });
  const { flush, status, conflict } = save;
  const { onReady } = props;

  useEffect(() => onReady({ flush }), [onReady, flush]);
  useEffect(() => () => void flush(), [flush]);
  useEffect(() => setDialogOpen(conflict !== null), [conflict]);

  const resolve = async (task: () => Promise<void> | void) => {
    setResolving(true);
    try {
      await task();
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex justify-end px-4 pt-1">
        {status === "conflict" && !dialogOpen ? (
          <button
            type="button"
            className={`text-caption underline ${STATUS_TONE.conflict}`}
            onClick={() => setDialogOpen(true)}
          >
            {t("text.save.resolveConflict")}
          </button>
        ) : (
          <span role="status" className={`text-caption ${STATUS_TONE[status]}`}>
            {t(STATUS_KEY[status])}
          </span>
        )}
      </div>
      <BlockEditor
        initialMarkdown={content.markdown}
        resetKey={`${props.doc.uuid}:${content.key}`}
        onChange={save.schedule}
      />
      {conflict && dialogOpen ? (
        <TextKbConflictDialog
          remoteMarkdown={conflict.remoteMarkdown}
          busy={resolving}
          onClose={() => setDialogOpen(false)}
          onDiscardMine={() => resolve(save.discardMine)}
          onOverwrite={() => resolve(() => save.overwrite(save.currentDraft()))}
          onSaveAsNew={() => resolve(() => save.saveAsNew(save.currentDraft()))}
        />
      ) : null}
    </div>
  );
}
