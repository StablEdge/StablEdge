import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArchiveRestore } from "../../../../shared/ui/icons";
import type { RecoveryMergeOptions, RecoverySource } from "../../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";

/**
 * 合并前的二次确认：勾选要带过来的数据域 + 说明合并语义（补缺 / 不删源 / 不覆盖更新）。
 *
 * 默认只勾选源目录里有内容的域——空域勾上也无事发生，但会让用户误以为"这次找回了任务"。
 */
export function DataRecoveryMergeDialog({
  source,
  onCancel,
  onConfirm,
}: {
  source: RecoverySource;
  onCancel: () => void;
  onConfirm: (options: RecoveryMergeOptions) => void;
}) {
  const { t } = useTranslation("settings");
  const [options, setOptions] = useState<RecoveryMergeOptions>({
    conversations: source.conversationCount > 0,
    skills: source.skillCount > 0,
    tasks: source.taskCount > 0,
    comprehensive: true,
  });
  const nothingSelected =
    !options.conversations && !options.skills && !options.tasks && !options.comprehensive;

  const toggle = (key: keyof RecoveryMergeOptions) =>
    setOptions((prev) => ({ ...prev, [key]: !prev[key] }));

  const rows: Array<{ key: keyof RecoveryMergeOptions; label: string; count: number }> = [
    {
      key: "conversations",
      label: t("dataRecovery.dialog.conversations", { count: source.conversationCount }),
      count: source.conversationCount,
    },
    {
      key: "skills",
      label: t("dataRecovery.dialog.skills", { count: source.skillCount }),
      count: source.skillCount,
    },
    {
      key: "tasks",
      label: t("dataRecovery.dialog.tasks", { count: source.taskCount }),
      count: source.taskCount,
    },
    {
      key: "comprehensive",
      label: t("dataRecovery.dialog.comprehensive"),
      count: 1,
    },
  ];

  return (
    <AppModal variant="form" onClose={onCancel}>
      <AppModalHeader
        title={t("dataRecovery.dialog.title")}
        closeLabel={t("dataRecovery.dialog.cancel")}
        icon={<ArchiveRestore size={18} />}
      />
      <AppModalBody>
        <div className="mb-4 truncate font-mono text-caption text-fg-muted" title={source.root}>
          {source.root}
        </div>
        <div className="mb-4 space-y-2">
          {rows.map((row) => (
            <label
              key={row.key}
              className="flex cursor-pointer items-center gap-3 rounded-chat-control bg-chat-inset px-3 py-2 text-body text-fg transition-colors hover:bg-chat-hover"
            >
              <input
                type="checkbox"
                checked={options[row.key]}
                onChange={() => toggle(row.key)}
                className="h-4 w-4 accent-brand"
              />
              <span className={row.count === 0 ? "text-fg-muted" : undefined}>{row.label}</span>
            </label>
          ))}
        </div>
        {nothingSelected ? (
          <InlineAlert tone="warning" className="mb-4">
            {t("dataRecovery.dialog.nothingSelected")}
          </InlineAlert>
        ) : null}
        <p className="text-body text-fg-muted">{t("dataRecovery.dialog.prompt")}</p>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("dataRecovery.dialog.cancel")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(options)}
          disabled={nothingSelected}
          className="rounded-chat-control bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t("dataRecovery.dialog.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
