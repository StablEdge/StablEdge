import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronRight,
  Pencil,
  Trash2,
} from "../../../../shared/ui/icons";
import type { MemoryAdminEntry, MemoryKind } from "../../../../generated/commands";
import { MEMORY_TITLE_MAX_CHARS } from "../../../../generated/memoryProtocol";
import { ExpandableTextarea } from "../../../../shared/ui/ExpandableTextarea";
import { ListEditor } from "../../../../shared/ui/ListEditor";
import { SettingsActionButton } from "../../ui/SettingsRows";
import {
  deriveMemoryTitle,
  MEMORY_TEXT_ROWS,
  memoryTextLimit,
  rejectMemory,
  REJECTION_PARAMS,
  type DeepBudget,
  type MemoryRejection,
} from "./memoryRules";

export const MEMORY_INPUT_CLASS =
  "min-w-0 rounded-chat-control bg-chat-field px-2 py-1 text-caption text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-chat-field-focus";
const CONFIRM_RESET_MS = 4000;
const ICON_BUTTON =
  "shrink-0 rounded-chat-control p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary disabled:opacity-40";

export interface MemoryChangeInput {
  /** 缺省沿用原种类。 */
  kind?: MemoryKind;
  /** 缺省沿用原标题；深刻记忆不带标题。 */
  title?: string;
  text: string;
  tags: string[];
}

export function MemoryEntryRow({
  item,
  budget,
  onSave,
  onDelete,
}: {
  item: MemoryAdminEntry;
  /** 这条所在范围、除这条之外的深刻记忆用量。 */
  budget: DeepBudget;
  onSave: (item: MemoryAdminEntry, change: MemoryChangeInput) => Promise<boolean>;
  onDelete: (item: MemoryAdminEntry) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const { entry } = item;
  const isDeep = entry.kind === "deep";
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState(entry.text);
  const [title, setTitle] = useState(entry.title);
  const [tags, setTags] = useState<string[]>(entry.tags);
  const [demoteTitle, setDemoteTitle] = useState<string | null>(null);
  const [rejection, setRejection] = useState<MemoryRejection | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), CONFIRM_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const startEdit = () => {
    setText(entry.text);
    setTitle(entry.title);
    setTags(entry.tags);
    setDemoteTitle(null);
    setRejection(null);
    setEditing(true);
  };

  const submit = async (change: MemoryChangeInput) => {
    const kind = change.kind ?? entry.kind;
    const rejected = rejectMemory(kind, change.text, change.title ?? entry.title, budget);
    setRejection(rejected);
    if (rejected) return false;
    setBusy(true);
    const ok = await onSave(item, change);
    setBusy(false);
    return ok;
  };

  const saveEdit = async () => {
    const change: MemoryChangeInput = { text, tags };
    if (!isDeep) change.title = title.trim();
    if (await submit(change)) setEditing(false);
  };

  const promote = () => void submit({ kind: "deep", text: entry.text, tags: entry.tags });

  const demote = async () => {
    if (demoteTitle === null) return;
    const change = {
      kind: "experience" as const,
      title: demoteTitle.trim(),
      text: entry.text,
      tags: entry.tags,
    };
    if (await submit(change)) setDemoteTitle(null);
  };

  const showBody = isDeep || expanded;
  const canSave = !busy && text.trim().length > 0 && (isDeep || title.trim().length > 0);

  return (
    <div className="space-y-2 px-4 py-2.5" data-testid="memory-row" data-kind={entry.kind}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {!isDeep && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="flex max-w-full items-center gap-1 text-left text-body font-medium text-fg"
            >
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span className="truncate">{entry.title}</span>
            </button>
          )}
          {!editing && showBody && (
            <p
              className={`whitespace-pre-wrap break-words text-body ${isDeep ? "text-fg" : "mt-1 pl-5 text-fg-secondary"}`}
            >
              {entry.text}
            </p>
          )}
          <div
            className={`mt-1 flex flex-wrap items-center gap-1.5 text-caption text-fg-muted ${isDeep ? "" : "pl-5"}`}
          >
            <span className="rounded-chat-tag bg-chat-inset px-1.5 text-micro">
              {t(`memoryPrompts.memory.source.${entry.source}`)}
            </span>
            {entry.tags.map((tag) => (
              <span key={tag} className="rounded-chat-tag bg-chat-inset px-1.5 text-micro">
                #{tag}
              </span>
            ))}
            <span>
              {t("memoryPrompts.memory.updatedAt", {
                time: new Date(entry.updated_at).toLocaleString(),
              })}
            </span>
          </div>
        </div>
        <button
          type="button"
          title={t("memoryPrompts.memory.edit")}
          aria-label={t("memoryPrompts.memory.edit")}
          onClick={() => (editing ? setEditing(false) : startEdit())}
          className={ICON_BUTTON}
        >
          <Pencil size={14} />
        </button>
        {isDeep ? (
          <button
            type="button"
            title={t("memoryPrompts.memory.demote")}
            aria-label={t("memoryPrompts.memory.demote")}
            disabled={busy}
            onClick={() => {
              setRejection(null);
              setDemoteTitle(deriveMemoryTitle(entry.text));
            }}
            className={ICON_BUTTON}
          >
            <ArrowDownToLine size={14} />
          </button>
        ) : (
          <button
            type="button"
            title={t("memoryPrompts.memory.promote")}
            aria-label={t("memoryPrompts.memory.promote")}
            disabled={busy}
            onClick={promote}
            className={ICON_BUTTON}
          >
            <ArrowUpToLine size={14} />
          </button>
        )}
        {confirming ? (
          <button
            type="button"
            onClick={() => void onDelete(item)}
            className="shrink-0 rounded-chat-control px-2 py-1 text-caption font-medium text-danger transition-colors hover:bg-danger-soft"
          >
            {t("memoryPrompts.memory.confirmDelete")}
          </button>
        ) : (
          <button
            type="button"
            title={t("memoryPrompts.memory.delete")}
            aria-label={t("memoryPrompts.memory.delete")}
            onClick={() => setConfirming(true)}
            className={`${ICON_BUTTON} hover:bg-danger-soft hover:text-danger`}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {rejection && (
        <p role="alert" className="text-caption text-warning">
          {t(`memoryPrompts.memory.reject.${rejection}`, REJECTION_PARAMS)}
        </p>
      )}
      {demoteTitle !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={demoteTitle}
            onChange={(e) => setDemoteTitle(e.target.value)}
            aria-label={t("memoryPrompts.memory.entryTitle")}
            placeholder={t("memoryPrompts.memory.titlePlaceholder", {
              max: MEMORY_TITLE_MAX_CHARS,
            })}
            className={`${MEMORY_INPUT_CLASS} flex-1`}
          />
          <SettingsActionButton inline onClick={() => setDemoteTitle(null)}>
            {t("memoryPrompts.memory.cancel")}
          </SettingsActionButton>
          <SettingsActionButton
            inline
            disabled={busy || !demoteTitle.trim()}
            onClick={() => void demote()}
          >
            {t("memoryPrompts.memory.confirmDemote")}
          </SettingsActionButton>
        </div>
      )}
      {editing && (
        <div className="space-y-2">
          {!isDeep && (
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label={t("memoryPrompts.memory.entryTitle")}
              placeholder={t("memoryPrompts.memory.titlePlaceholder", {
                max: MEMORY_TITLE_MAX_CHARS,
              })}
              className={`${MEMORY_INPUT_CLASS} w-full`}
            />
          )}
          <ExpandableTextarea
            autoFocus
            value={text}
            onValueChange={setText}
            onSubmit={() => {
              if (canSave) void saveEdit();
            }}
            submitAction="save"
            minRows={MEMORY_TEXT_ROWS.min}
            maxRows={MEMORY_TEXT_ROWS.max}
            expandTitle={isDeep ? undefined : t("memoryPrompts.memory.expandTitle")}
            limit={memoryTextLimit(entry.kind)}
            showCount
            aria-label={t("memoryPrompts.memory.text")}
            className={`${MEMORY_INPUT_CLASS} w-full text-body`}
          />
          <ListEditor
            variant="chips"
            value={tags}
            onChange={setTags}
            ariaLabel={t("memoryPrompts.memory.tags")}
          />
          <div className="flex items-center justify-end gap-2">
            <SettingsActionButton inline onClick={() => setEditing(false)}>
              {t("memoryPrompts.memory.cancel")}
            </SettingsActionButton>
            <SettingsActionButton inline disabled={!canSave} onClick={() => void saveEdit()}>
              {t("memoryPrompts.memory.save")}
            </SettingsActionButton>
          </div>
        </div>
      )}
    </div>
  );
}
