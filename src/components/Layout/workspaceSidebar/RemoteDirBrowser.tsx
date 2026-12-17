import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, Folder, Loader2, RotateCw } from "../../../shared/ui/icons";
import type { RemoteDirEntryInfo } from "../../../generated/commands";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { FIELD_COMPACT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";

/** 远端浏览根路径（SFTP 无 `~` 展开，从根开始向下钻取）。 */
const REMOTE_ROOT = "/";

/** 计算 POSIX 路径的父目录（根目录的父仍是根）。 */
function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return REMOTE_ROOT;
  return trimmed.slice(0, idx);
}

/**
 * 远端目录浏览器（新建 SSH 远程项目时选择项目根目录）。
 *
 * 经 `ssh_list_remote_dir` 拉取远端目录（宿主按需建连，首次可能较慢）；
 * 点击子目录下钻，工具栏支持返回上一级 / 手动输入路径跳转。当前路径即
 * 「选中的项目目录」，由父组件通过 `onPathChange` 消费。
 */
export function RemoteDirBrowser({
  profileId,
  path,
  onPathChange,
}: {
  profileId: string;
  path: string;
  onPathChange: (path: string) => void;
}) {
  const { t } = useTranslation("workspace");
  const [entries, setEntries] = useState<RemoteDirEntryInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState(path);

  useEffect(() => {
    setPathDraft(path);
  }, [path]);

  const loadDir = useCallback(
    async (target: string) => {
      setLoading(true);
      setError(null);
      try {
        const list = await invokeCmd(CMD.SSH_LIST_REMOTE_DIR, { profileId, path: target });
        setEntries(list.filter((e) => e.is_dir));
      } catch (e) {
        setEntries([]);
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    [profileId],
  );

  useEffect(() => {
    void loadDir(path);
  }, [path, loadDir]);

  const jumpTo = () => {
    const target = pathDraft.trim() || REMOTE_ROOT;
    onPathChange(target);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPathChange(parentOf(path))}
          disabled={loading || path === REMOTE_ROOT}
          title={t("sidebar.remoteUp")}
          className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ArrowUp size={14} />
        </button>
        <input
          value={pathDraft}
          onChange={(e) => setPathDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") jumpTo();
          }}
          spellCheck={false}
          className={`${FIELD_COMPACT_INPUT_CLASS} min-w-0 flex-1 font-mono`}
        />
        <button
          type="button"
          onClick={jumpTo}
          disabled={loading}
          title={t("sidebar.remoteGo")}
          className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCw size={14} />
        </button>
      </div>

      <div className="h-44 overflow-y-auto rounded-md border border-line bg-surface-elevated">
        {loading ? (
          <div className="flex items-center gap-2 px-3 py-2.5 text-caption text-fg-subtle">
            <Loader2 size={13} className="animate-spin" /> {t("sidebar.remoteLoading")}
          </div>
        ) : error ? (
          <div className="break-all px-3 py-2.5 text-caption text-danger">
            {t("sidebar.remoteListFailed", { error })}
          </div>
        ) : entries.length === 0 ? (
          <div className="px-3 py-2.5 text-caption text-fg-subtle">
            {t("sidebar.remoteEmptyDir")}
          </div>
        ) : (
          entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              onClick={() => onPathChange(entry.path)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-fg-secondary transition-colors hover:bg-surface-hover"
            >
              <Folder size={13} className="shrink-0 text-fg-muted" />
              <span className="truncate">{entry.name}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
