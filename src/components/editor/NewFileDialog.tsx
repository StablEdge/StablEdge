import { useEffect, useRef, useState } from "react";
import { FilePlus2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { useNewFileDialogStore } from "../../stores/newFileDialogStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { joinPath } from "../Layout/projectFiles/fileActions";
import { FileIcon } from "../fileIcons/FileIcon";
import { NEW_FILE_DIALOG_DEFAULT_NAME, NEW_FILE_DIALOG_PPTX_SUFFIX } from "./newFileDialogConfig";

function isPptxFileName(name: string): boolean {
  return name.toLowerCase().endsWith(NEW_FILE_DIALOG_PPTX_SUFFIX);
}

/** 全局新建文件弹窗：由 Ctrl+Shift+N 或主页「创建文件」卡片打开。 */
export function NewFileDialog() {
  const { t } = useTranslation("editor");
  const open = useNewFileDialogStore((s) => s.open);
  const closeDialog = useNewFileDialogStore((s) => s.closeDialog);
  const activeWorkspace = useWorkspaceStore((s) => s.state?.active_workspace ?? null);
  const projectsHome = useWorkspaceStore((s) => s.state?.projects_home ?? null);
  const bumpFileTree = useWorkspaceStore((s) => s.bumpFileTree);
  const openFile = useEditorStore((s) => s.openFile);
  const [fileName, setFileName] = useState(NEW_FILE_DIALOG_DEFAULT_NAME);
  const [feedback, setFeedback] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootPath = activeWorkspace?.path ?? projectsHome;

  useEffect(() => {
    if (!open) return;
    setFileName(NEW_FILE_DIALOG_DEFAULT_NAME);
    setFeedback(null);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    const trimmed = fileName.trim();
    if (!trimmed) {
      setFeedback(t("newFile.emptyName"));
      return;
    }
    if (!rootPath) {
      setFeedback(t("newFile.noWorkspace"));
      return;
    }
    const path = joinPath(rootPath, trimmed);
    try {
      if (isPptxFileName(trimmed)) {
        await invokeCmd(CMD.OFFICE_CREATE_PPTX, {
          request: { path, title: null, thread_id: null, action_name: null },
        });
      } else {
        await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: "" });
      }
      bumpFileTree();
      await openFile(path);
      closeDialog();
    } catch (e) {
      logger.error(`全局新建文件失败 (${path}): ${String(e)}`);
      setFeedback(t("newFile.createFailed"));
    }
  };

  return (
    <AppModal variant="compact" onClose={closeDialog}>
      <AppModalHeader
        title={t("newFile.title")}
        description={t("newFile.description")}
        closeLabel={t("newFile.cancel")}
        icon={<FileIcon fileName={fileName.trim() || NEW_FILE_DIALOG_DEFAULT_NAME} size={18} />}
      />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <AppModalBody>
          <input
            ref={inputRef}
            value={fileName}
            onChange={(e) => setFileName(e.currentTarget.value)}
            placeholder={t("newFile.placeholder")}
            className="h-10 w-full rounded-lg border border-line bg-surface-elevated px-3 text-body text-fg outline-none transition-colors focus:border-brand-400"
          />
          {feedback ? <p className="mt-2 text-body text-warning">{feedback}</p> : null}
        </AppModalBody>
        <AppModalFooter>
          <button
            type="button"
            onClick={closeDialog}
            className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t("newFile.cancel")}
          </button>
          <button
            type="submit"
            className="flex items-center gap-1 rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-600"
          >
            <FilePlus2 size={14} /> {t("newFile.create")}
          </button>
        </AppModalFooter>
      </form>
    </AppModal>
  );
}
