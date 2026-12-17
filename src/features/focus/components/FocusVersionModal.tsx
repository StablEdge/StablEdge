import { History, Trash2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { logger } from "../../../platform/log";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { DRAFT_FOCUS_KEY, useFocusStore } from "../focusStore";
import { applyFocusVersion, deleteFocusVersion } from "../focusPersistence";
import { parseFocusConfig, type FocusPromptVersion } from "../focusRecords";

/** 工作要求的历史版本：本对话的在上，其他对话的在下，都可以选用。 */
export function FocusVersionModal({
  threadKey,
  onClose,
}: {
  threadKey: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("chat");
  const versions = useFocusStore((s) => s.versions);
  const threads = useChatStore((s) => s.threads);
  const mine = versions.filter((v) => v.threadKey === threadKey);
  const others = versions.filter((v) => v.threadKey !== threadKey);

  const threadTitle = (key: string) =>
    key === DRAFT_FOCUS_KEY
      ? t("focus.history.newThread")
      : threads.find((thread) => thread.id === key)?.title || t("focus.history.untitled");

  const use = (version: FocusPromptVersion) => {
    applyFocusVersion(threadKey, version);
    onClose();
  };
  const remove = (version: FocusPromptVersion) =>
    void deleteFocusVersion(version.id).catch((error) =>
      logger.warn("focus version delete failed:", error),
    );

  const row = (version: FocusPromptVersion, showThread: boolean) => {
    const targets = parseFocusConfig(version.configJson)?.targets.length ?? 0;
    return (
      <li
        key={version.id}
        className="group flex items-start gap-3 rounded-lg border border-line px-3 py-2"
      >
        <div className="min-w-0 flex-1">
          <p className="line-clamp-3 whitespace-pre-wrap break-words text-body text-fg">
            {version.prompt || t("focus.history.noPrompt")}
          </p>
          <p className="mt-1 truncate text-caption text-fg-subtle">
            {new Date(version.createdAt).toLocaleString(i18n.language)}
            {" · "}
            {t("focus.history.targets", { count: targets })}
            {showThread && ` · ${threadTitle(version.threadKey)}`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => remove(version)}
          title={t("focus.history.delete")}
          aria-label={t("focus.history.delete")}
          className="shrink-0 rounded p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
        >
          <Trash2 size={13} />
        </button>
        <button
          type="button"
          onClick={() => use(version)}
          className="shrink-0 rounded-lg bg-brand-500 px-3 py-1 text-caption text-on-accent transition-opacity hover:opacity-90"
        >
          {t("focus.history.use")}
        </button>
      </li>
    );
  };

  const section = (title: string, items: FocusPromptVersion[], showThread: boolean) => (
    <section>
      <h3 className="mb-2 text-caption font-medium text-fg-muted">{title}</h3>
      {items.length === 0 ? (
        <p className="py-3 text-caption text-fg-subtle">{t("focus.history.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">{items.map((v) => row(v, showThread))}</ul>
      )}
    </section>
  );

  return (
    <AppModal variant="form" onClose={onClose}>
      <AppModalHeader
        title={t("focus.history.title")}
        description={t("focus.history.note")}
        icon={<History size={16} className="text-brand-500" />}
        closeLabel={t("focus.history.close")}
      />
      <AppModalBody className="flex flex-col gap-5">
        {section(t("focus.history.thisThread"), mine, false)}
        {section(t("focus.history.otherThreads"), others, true)}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("focus.history.close")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
