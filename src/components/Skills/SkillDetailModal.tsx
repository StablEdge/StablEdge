import { requireAccountScopeToken } from "../../platform/accountScope";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Puzzle,
  FileText,
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  Save,
  Loader2,
  AlertCircle,
} from "../../shared/ui/icons";
import { AppModal, AppModalBody, AppModalHeader, AppModalSidebar } from "../../shared/ui/AppModal";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { emitUiEvent } from "../../platform/emit";
import { sidecarFetch, SidecarNotReadyError, type SidecarPost } from "../../platform/sidecar";
import { logger } from "../../platform/log";
import { type SkillInfo, skillBadgeKey, skillDisplayName } from "./skillTypes";
import { TEAM_SKILL_UI } from "../../flavor/teamSkillUi";
import { formatBytes } from "../../shared/format/bytes";

/** 详情预览只读文件开头这么多字节；超出部分不显示，截断后也不允许保存（会丢尾部）。 */
export const SKILL_FILE_PREVIEW_MAX_BYTES = 256 * 1024;

function formatTimestamp(ms: number | undefined): string {
  if (!ms || ms <= 0) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}

interface DirItem {
  name: string;
  path: string;
  is_dir: boolean;
}

const TEXT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "json",
  "yaml",
  "yml",
  "toml",
  "py",
  "js",
  "ts",
  "tsx",
  "jsx",
  "css",
  "html",
  "htm",
  "xml",
  "csv",
  "sh",
  "bat",
  "ps1",
  "ini",
  "cfg",
  "conf",
  "env",
  "gitignore",
]);

function isTextFile(name: string): boolean {
  if (!name.includes(".")) return true;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return TEXT_EXTENSIONS.has(ext);
}

function TreeItem({
  entry,
  depth,
  selectedPath,
  onSelect,
}: {
  entry: DirItem;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string, name: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState<DirItem[] | null>(null);
  const [loading, setLoading] = useState(false);

  const loadChildren = useCallback(async () => {
    setLoading(true);
    try {
      const items = (await invokeCmd(CMD.FS_LIST_DIR, { path: entry.path })) as DirItem[];
      setChildren(items);
    } catch (e) {
      logger.error("skill tree list dir failed:", e);
      setChildren([]);
    } finally {
      setLoading(false);
    }
  }, [entry.path]);

  const handleClick = () => {
    if (entry.is_dir) {
      const next = !expanded;
      setExpanded(next);
      if (next && children === null) void loadChildren();
    } else {
      onSelect(entry.path, entry.name);
    }
  };

  const selected = selectedPath === entry.path;

  return (
    <div>
      <button
        type="button"
        onClick={handleClick}
        className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-caption transition-colors ${
          selected
            ? "bg-surface-active text-fg"
            : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
        }`}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
      >
        {entry.is_dir ? (
          <>
            {expanded ? (
              <ChevronDown size={13} className="shrink-0 text-fg-subtle" />
            ) : (
              <ChevronRight size={13} className="shrink-0 text-fg-subtle" />
            )}
            {expanded ? (
              <FolderOpen size={14} className="shrink-0 text-brand" />
            ) : (
              <Folder size={14} className="shrink-0 text-brand" />
            )}
          </>
        ) : (
          <>
            <span className="w-[13px] shrink-0" />
            <FileText size={14} className="shrink-0 text-fg-subtle" />
          </>
        )}
        <span className="truncate">{entry.name}</span>
        {loading && <Loader2 size={12} className="ml-auto shrink-0 animate-spin text-fg-subtle" />}
      </button>
      {entry.is_dir && expanded && children && (
        <div>
          {children.map((child) => (
            <TreeItem
              key={child.path}
              entry={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function SkillDetailModal({
  skill,
  onClose,
  onSaved,
}: {
  skill: SkillInfo;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation("skills");
  const [rootItems, setRootItems] = useState<DirItem[] | null>(null);
  const [treeError, setTreeError] = useState(false);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string>("");
  const [content, setContent] = useState("");
  const [original, setOriginal] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  /** 当前文件被截断时的总大小；未截断为 null。 */
  const [truncatedSize, setTruncatedSize] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const [customName, setCustomName] = useState(skill.custom_name ?? "");
  const [savedCustomName, setSavedCustomName] = useState(skill.custom_name?.trim() ?? "");
  const [savingName, setSavingName] = useState(false);

  const dirty = content !== original;
  const editable =
    selectedPath !== null &&
    fileError === null &&
    truncatedSize === null &&
    isTextFile(selectedName);
  const nameDirty = customName.trim() !== savedCustomName;

  const handleSaveCustomName = async () => {
    if (savingName || !nameDirty) return;
    const next = customName.trim();
    setSavingName(true);
    try {
      await invokeCmd(CMD.SKILL_DB_SET_CUSTOM_NAME, {
        name: skill.name,
        customName: next,
        scopeToken: requireAccountScopeToken(),
      });
      setSavedCustomName(next);
      emitUiEvent(EVENT.UI.SKILLS_CHANGED, {}).catch(() => {});
      onSaved();
    } catch (e) {
      logger.error("skill set custom name failed:", e);
    } finally {
      setSavingName(false);
    }
  };

  const openFile = useCallback(async (path: string, name: string) => {
    setSelectedPath(path);
    setSelectedName(name);
    setTruncatedSize(null);
    if (!isTextFile(name)) {
      setFileError("binary");
      setContent("");
      setOriginal("");
      return;
    }
    setFileLoading(true);
    setFileError(null);
    try {
      const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
        path,
        maxBytes: SKILL_FILE_PREVIEW_MAX_BYTES,
      });
      setContent(head.text);
      setOriginal(head.text);
      setTruncatedSize(head.truncated ? head.total_size : null);
    } catch (e) {
      logger.error("skill file read failed:", e);
      setFileError("read");
      setContent("");
      setOriginal("");
    } finally {
      setFileLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const items = (await invokeCmd(CMD.FS_LIST_DIR, { path: skill.source_path })) as DirItem[];
        if (cancelled) return;
        setRootItems(items);
        const skillMd = items.find((i) => !i.is_dir && i.name.toLowerCase() === "skill.md");
        const firstFile = skillMd ?? items.find((i) => !i.is_dir);
        if (firstFile) void openFile(firstFile.path, firstFile.name);
      } catch (e) {
        logger.error("skill root list dir failed:", e);
        if (!cancelled) setTreeError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [skill.source_path, openFile]);

  const reloadSkillRegistry = async () => {
    try {
      await sidecarFetch<SidecarPost<"/api/v1/skills/reload">>("/api/v1/skills/reload", {
        method: "POST",
      });
    } catch (e) {
      if (!(e instanceof SidecarNotReadyError)) {
        logger.warn("skill reload after edit failed:", e);
      }
    }
    try {
      await invokeCmd(CMD.SKILL_SYNC_FROM_SIDECAR);
    } catch (e) {
      logger.warn("skill sync after edit failed:", e);
    }
    emitUiEvent(EVENT.UI.SKILLS_CHANGED, {}).catch(() => {});
  };

  const handleSave = async () => {
    if (!selectedPath || !dirty || saving) return;
    setSaving(true);
    try {
      await invokeCmd(CMD.FS_WRITE_TEXT, { path: selectedPath, content });
      setOriginal(content);
      if (selectedName.toLowerCase() === "skill.md") {
        await reloadSkillRegistry();
        onSaved();
      }
    } catch (e) {
      logger.error("skill file save failed:", e);
      setFileError("save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppModal variant="workspace" onClose={onClose}>
      <AppModalHeader
        icon={<Puzzle size={18} />}
        closeLabel={t("detail.close")}
        title={
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate">
              {skillDisplayName({ name: skill.name, custom_name: savedCustomName })}
            </span>
            {savedCustomName && (
              <span
                className="truncate text-caption font-normal text-fg-subtle"
                title={t("detail.originalName")}
              >
                {skill.name}
              </span>
            )}
            {skill.version && (
              <span className="text-caption font-normal text-fg-subtle">v{skill.version}</span>
            )}
          </div>
        }
        description={skill.description || t("noDescription")}
        meta={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="rounded-full bg-surface-active px-2 py-0.5 text-micro font-medium text-fg-secondary">
              {t(`source.${skillBadgeKey(skill)}`)}
            </span>
            {typeof skill.id === "number" && skill.id > 0 && (
              <span>{t("detail.meta.id", { id: skill.id })}</span>
            )}
            <span>{t("detail.meta.useCount", { count: skill.use_count ?? 0 })}</span>
            <span>{t("detail.meta.createdAt", { time: formatTimestamp(skill.created_at) })}</span>
            <span>{t("detail.meta.updatedAt", { time: formatTimestamp(skill.updated_at) })}</span>
            {skill.uuid && (
              <span className="font-mono" title={skill.uuid}>
                {t("detail.meta.uuid", { uuid: skill.uuid.slice(0, 8) })}
              </span>
            )}
            {skill.dir_hash && (
              <span className="font-mono" title={skill.dir_hash}>
                {t("detail.meta.hash", { hash: skill.dir_hash.slice(0, 8) })}
              </span>
            )}
          </div>
        }
      >
        <div className="mt-2 flex items-center gap-2">
          <label className="shrink-0 text-caption text-fg-subtle">{t("detail.customName")}</label>
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder={skill.name}
            className="min-w-0 flex-1 rounded-lg bg-surface-active px-2.5 py-1.5 text-body text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-surface-hover"
          />
          <button
            type="button"
            onClick={handleSaveCustomName}
            disabled={!nameDirty || savingName}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-surface-active px-2.5 py-1.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40"
          >
            {savingName ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            {t("detail.customNameSave")}
          </button>
        </div>
        <TEAM_SKILL_UI.SkillPublishPanel skill={skill} />
      </AppModalHeader>

      <AppModalBody padded={false} scrollable={false} className="flex">
        <AppModalSidebar>
          <div className="px-4 py-2 text-caption font-medium uppercase tracking-wide text-fg-subtle">
            {t("detail.files")}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {treeError ? (
              <div className="px-2 py-4 text-caption text-fg-subtle">{t("detail.treeError")}</div>
            ) : rootItems === null ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 size={18} className="animate-spin text-fg-muted" />
              </div>
            ) : rootItems.length === 0 ? (
              <div className="px-2 py-4 text-caption text-fg-subtle">{t("detail.empty")}</div>
            ) : (
              rootItems.map((item) => (
                <TreeItem
                  key={item.path}
                  entry={item}
                  depth={0}
                  selectedPath={selectedPath}
                  onSelect={openFile}
                />
              ))
            )}
          </div>
        </AppModalSidebar>

        <div className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="flex items-center gap-2 bg-surface-elevated px-4 py-2">
            <FileText size={14} className="shrink-0 text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate text-caption text-fg-secondary">
              {selectedName || t("detail.selectFile")}
            </span>
            {dirty && editable && (
              <span className="shrink-0 text-caption text-warning">{t("detail.unsaved")}</span>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={!editable || !dirty || saving}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-surface-active px-3 py-1.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {t("detail.save")}
            </button>
          </div>

          <div className="min-h-0 flex-1">
            {fileLoading ? (
              <div className="flex h-full items-center justify-center">
                <Loader2 size={20} className="animate-spin text-fg-muted" />
              </div>
            ) : fileError === "binary" ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-fg-subtle">
                <AlertCircle size={28} strokeWidth={1.5} />
                <p className="text-caption">{t("detail.binary")}</p>
              </div>
            ) : fileError === "read" ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-fg-subtle">
                <AlertCircle size={28} strokeWidth={1.5} />
                <p className="text-caption">{t("detail.readError")}</p>
              </div>
            ) : selectedPath === null ? (
              <div className="flex h-full items-center justify-center text-caption text-fg-subtle">
                {t("detail.selectFile")}
              </div>
            ) : (
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                readOnly={truncatedSize !== null}
                spellCheck={false}
                className="h-full w-full resize-none border-0 bg-surface p-4 font-mono text-caption leading-relaxed text-fg-secondary outline-none"
              />
            )}
          </div>
          {truncatedSize !== null && fileError === null && (
            <div
              data-testid="skill-file-truncated"
              className="bg-warning-soft px-4 py-2 text-caption text-warning"
            >
              {t("detail.truncated", {
                shown: formatBytes(SKILL_FILE_PREVIEW_MAX_BYTES),
                total: formatBytes(truncatedSize),
              })}
            </div>
          )}
          {fileError === "save" && (
            <div className="bg-danger-soft px-4 py-2 text-caption text-danger">
              {t("detail.saveError")}
            </div>
          )}
        </div>
      </AppModalBody>
    </AppModal>
  );
}
