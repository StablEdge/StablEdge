import { useEffect, useState } from "react";
import { Check, FileText, Plus, Server } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { pickFilePath } from "../../../platform/dialog";
import { fileKey, fileLabel, filePath, MAX_FOCUS_FILES, type FocusFileTarget } from "../focusFiles";
import { useFocusFileStore } from "../focusFileStore";
import { FocusRemoteFileForm } from "./FocusRemoteFileForm";
import { FocusShellTeeHint } from "./FocusShellTeeHint";

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3";

function FocusFileCard({
  target,
  preview,
  selected,
  onToggle,
}: {
  target: FocusFileTarget;
  preview: string | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("chat");
  const path = filePath(target);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={`flex flex-col overflow-hidden rounded-xl border bg-surface-elevated text-left transition-colors ${
        selected ? "border-brand-500 ring-1 ring-brand-500" : "border-line hover:border-line-strong"
      }`}
    >
      <div className="relative aspect-video overflow-hidden bg-surface-active">
        {preview ? (
          <pre className="h-full overflow-hidden whitespace-pre px-2.5 py-2 font-mono text-micro text-fg-secondary">
            {preview}
          </pre>
        ) : (
          <span className="flex h-full items-center justify-center text-caption text-fg-subtle">
            {t("focus.file.noPreview")}
          </span>
        )}
        {selected && (
          <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-brand-500 text-on-accent">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        <FileText size={14} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate text-body text-fg">{fileLabel(target, t)}</span>
        <span className="shrink-0 rounded bg-surface-hover px-1.5 text-micro text-fg-muted">
          {target.source.kind === "ssh" ? "SSH" : t("focus.file.local")}
        </span>
      </div>
      <div className="truncate px-3 pb-2 text-caption text-fg-subtle" title={path}>
        {path}
      </div>
    </button>
  );
}

/** 选择弹窗里的「日志文件」组：已加的文件、加本机 / 远端文件、系统终端的写文件提示。 */
export function FocusFilePickerSection({
  files,
  selected,
  onToggle,
  onAdd,
}: {
  files: FocusFileTarget[];
  selected: string[];
  onToggle: (key: string) => void;
  onAdd: (target: FocusFileTarget) => void;
}) {
  const { t } = useTranslation("chat");
  const previews = useFocusFileStore((s) => s.previews);
  const refreshPreview = useFocusFileStore((s) => s.refreshPreview);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const full = files.length >= MAX_FOCUS_FILES;

  const keys = files.map((f) => fileKey(f.source)).join("\n");
  useEffect(() => {
    for (const target of files) void refreshPreview(target);
    // 只在文件清单变了时取一次缩略图。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, refreshPreview]);

  const addLocal = async () => {
    const path = await pickFilePath({ title: t("focus.file.pickTitle") });
    if (path) onAdd({ source: { kind: "local", path } });
  };
  const addButton =
    "flex aspect-video flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line text-caption text-fg-muted transition-colors hover:border-brand-400 hover:text-fg disabled:opacity-50";

  return (
    <section>
      <h3 className="mb-2 text-caption font-medium text-fg-muted">{t("focus.picker.files")}</h3>
      <div className={GRID}>
        {files.map((target) => {
          const key = fileKey(target.source);
          return (
            <FocusFileCard
              key={key}
              target={target}
              preview={previews[key]}
              selected={selected.includes(key)}
              onToggle={() => onToggle(key)}
            />
          );
        })}
        <button type="button" onClick={() => void addLocal()} disabled={full} className={addButton}>
          <Plus size={16} />
          {t("focus.file.addLocal")}
        </button>
        <button
          type="button"
          onClick={() => setRemoteOpen((open) => !open)}
          disabled={full}
          aria-expanded={remoteOpen}
          className={addButton}
        >
          <Server size={16} />
          {t("focus.file.addRemote")}
        </button>
      </div>
      {remoteOpen && (
        <FocusRemoteFileForm
          onCancel={() => setRemoteOpen(false)}
          onAdd={(target) => {
            onAdd(target);
            setRemoteOpen(false);
          }}
        />
      )}
      <FocusShellTeeHint />
    </section>
  );
}
