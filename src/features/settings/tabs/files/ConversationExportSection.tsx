import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileDown } from "../../../../shared/ui/icons";
import type { ThreadInfo } from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";
import { pickSaveFilePath } from "../../../../platform/dialog";
import { invokeCmd } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useChatStore } from "../../../../stores/chatStore";
import {
  SettingsActionButton,
  SettingsSection,
  SettingsSelectRow,
  SettingsStatusLine,
  type SettingsOption,
} from "../../ui/SettingsRows";
import { transientSuccess, useTransientMessage } from "../../ui/useTransientMessage";
import {
  CONVERSATION_EXPORT_EXTENSION,
  buildConversationExport,
  conversationExportFileName,
  serializeConversationExport,
} from "./conversationExport";

/** 导出成功提示里带完整路径，给用户多一点阅读时间。 */
const EXPORT_MESSAGE_TIMEOUT_MS = 8000;

type LoadState = "loading" | "ready" | "failed";

function defaultThreadId(threads: ThreadInfo[], activeThreadId: string | null): string {
  if (activeThreadId && threads.some((thread) => thread.id === activeThreadId)) {
    return activeThreadId;
  }
  return threads[0]?.id ?? "";
}

/**
 * 「导出对话数据」：选一个对话，把持久层段与前端内存快照原样写成 JSON。
 * 整个流程只读 user.db，写入目标只有用户在另存为对话框里选的文件。
 * 放在「高级与诊断 › 诊断」，标题旁带「排障用」：导出的不是备份，不能导回。
 */
export function ConversationExportSection() {
  const { t } = useTranslation("settings");
  const { message, tone, show } = useTransientMessage(EXPORT_MESSAGE_TIMEOUT_MS);
  const [threads, setThreads] = useState<ThreadInfo[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [selectedId, setSelectedId] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invokeCmd(CMD.THREAD_LIST)
      .then((list) => {
        if (cancelled) return;
        setThreads(list);
        setSelectedId(defaultThreadId(list, useChatStore.getState().activeThreadId));
        setLoadState("ready");
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        logger.warn("[settings] 读取对话列表失败", cause);
        setError(String(cause));
        setLoadState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const options = useMemo<Array<SettingsOption<string>>>(
    () =>
      threads.map((thread) => ({
        value: thread.id,
        label: thread.title.trim() || t("files.export.untitled"),
      })),
    [threads, t],
  );

  const selected = threads.find((thread) => thread.id === selectedId) ?? null;

  const runExport = async () => {
    if (!selected) return;
    setExporting(true);
    setError(null);
    try {
      const now = new Date();
      const path = await pickSaveFilePath({
        title: t("files.export.dialogTitle"),
        defaultPath: conversationExportFileName(selected.id, now),
        filters: [{ name: "JSON", extensions: [CONVERSATION_EXPORT_EXTENSION] }],
      });
      if (!path) return;
      const payload = await buildConversationExport(selected, useChatStore.getState(), now);
      await invokeCmd(CMD.FS_WRITE_TEXT, { path, content: serializeConversationExport(payload) });
      show(transientSuccess(t("files.export.done", { path })));
    } catch (cause) {
      logger.warn("[settings] 导出对话数据失败", cause);
      setError(t("files.export.failed", { error: String(cause) }));
    } finally {
      setExporting(false);
    }
  };

  const hasThreads = loadState === "ready" && threads.length > 0;

  // 12-01：原来「导出为 JSON / 选择保存位置后写出文件 / 导出」单占一行说三遍，只留按钮，放在选对话那一行里。
  const exportButton = (
    <SettingsActionButton inline onClick={() => void runExport()} disabled={!selected || exporting}>
      {exporting ? <RingSpinner size={14} /> : null}
      {t("files.export.action")}
    </SettingsActionButton>
  );

  return (
    <SettingsSection
      title={
        <>
          {t("files.export.title")}
          <span className="rounded-chat-tag bg-chat-inset px-1.5 text-caption font-normal text-fg-muted">
            {t("files.export.badge")}
          </span>
        </>
      }
      icon={<FileDown size={16} />}
      description={t("files.export.description")}
    >
      {hasThreads ? (
        <SettingsSelectRow
          title={t("files.export.threadTitle")}
          description={t("files.export.threadDescription")}
          value={selectedId}
          options={options}
          onChange={setSelectedId}
          disabled={exporting}
          ariaLabel={t("files.export.threadTitle")}
          trailing={exportButton}
        />
      ) : (
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <p className="text-caption text-fg-muted">
            {loadState === "loading" ? t("files.export.loading") : t("files.export.empty")}
          </p>
          {exportButton}
        </div>
      )}
      <SettingsStatusLine message={message} tone={tone} />
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
    </SettingsSection>
  );
}
