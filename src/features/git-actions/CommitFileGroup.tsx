/**
 * 提交弹窗里的一个文件分组：可折叠的组头（三态勾选 + 名称 + 数量）和组内文件行。
 * 产物目录动辄上万个文件，展开后只渲染前 {@link GROUP_RENDER_LIMIT} 行，余下的只显示数量。
 */
import { useEffect, useRef } from "react";
import { ChevronDown, ChevronRight } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { GitChange, GitChangeKind } from "../../generated/commands";
import { openWith } from "../open-with/openWith";
import { GROUP_RENDER_LIMIT } from "./commitFileConstants";
import { relPath } from "./gitPaths";
import {
  type CheckState,
  type CommitDraft,
  checkState,
  isChecked,
  useGitPublishStore,
} from "./gitPublishStore";

const STATUS_LETTER: Record<GitChangeKind, { letter: string; tone: string }> = {
  modified: { letter: "M", tone: "text-brand" },
  added: { letter: "A", tone: "text-success" },
  deleted: { letter: "D", tone: "text-danger" },
  renamed: { letter: "R", tone: "text-info" },
  untracked: { letter: "U", tone: "text-success" },
};

export function TriStateCheckbox({
  state,
  label,
  testId,
  onChange,
}: {
  state: CheckState;
  label: string;
  testId?: string;
  onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      data-testid={testId}
      checked={state === "all"}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

function formatTime(ms: number, locale: string, today: boolean): string {
  const date = new Date(ms);
  return today
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(locale);
}

export function CommitFileGroup({
  root,
  groupKey,
  label,
  changes,
  draft,
  readOnly,
  collapsed,
  showTime,
  onToggle,
  onOpenFile,
}: {
  root: string;
  groupKey: string;
  label: string;
  changes: readonly GitChange[];
  draft: CommitDraft | undefined;
  readOnly: boolean;
  collapsed: boolean;
  /** 时间分组下在行尾显示修改时间（今天的只显示时刻）。 */
  showTime: "today" | "date" | null;
  onToggle: () => void;
  onOpenFile: () => void;
}) {
  const { t, i18n } = useTranslation("workspace");
  const store = useGitPublishStore.getState;
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const shown = collapsed ? [] : changes.slice(0, GROUP_RENDER_LIMIT);
  const hidden = collapsed ? 0 : changes.length - shown.length;

  return (
    <li data-testid="git-commit-group" data-group={groupKey}>
      <div className="flex items-center gap-1.5 bg-surface-muted px-2 py-0.5 text-caption text-fg-muted">
        {readOnly ? null : (
          <TriStateCheckbox
            state={checkState(draft, changes)}
            label={label}
            testId="git-commit-group-check"
            onChange={(checked) =>
              store().setAllChecked(
                root,
                changes.map((change) => change.path),
                checked,
              )
            }
          />
        )}
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-fg"
        >
          <Chevron size={12} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 truncate" title={label}>
            {label}
          </span>
          <span className="shrink-0 tabular-nums text-fg-subtle">{changes.length}</span>
        </button>
      </div>
      {shown.length > 0 ? (
        <ul>
          {shown.map((change) => {
            const status = STATUS_LETTER[change.status];
            const rel = relPath(root, change.path);
            return (
              <li
                key={change.path}
                className="flex items-center gap-2 py-0.5 pl-6 pr-2 text-caption"
              >
                {readOnly ? null : (
                  <input
                    type="checkbox"
                    aria-label={rel}
                    data-testid="git-commit-file"
                    checked={isChecked(draft, change)}
                    onChange={(e) => store().setChecked(root, change.path, e.target.checked)}
                  />
                )}
                <span className={`w-3 shrink-0 font-mono ${status.tone}`} title={change.status}>
                  {status.letter}
                </span>
                <button
                  type="button"
                  title={change.path}
                  onClick={() => {
                    onOpenFile();
                    void openWith({ path: change.path, source: "git" }, { showEditor: true });
                  }}
                  className="min-w-0 flex-1 truncate text-left text-fg-secondary hover:text-fg hover:underline"
                >
                  {rel}
                </button>
                {showTime && change.mtime_ms != null ? (
                  <span className="shrink-0 tabular-nums text-micro text-fg-subtle">
                    {formatTime(change.mtime_ms, i18n.language, showTime === "today")}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <div className="py-0.5 pl-6 pr-2 text-micro text-fg-subtle">
          {t("gitActions.commit.moreRows", { count: hidden })}
        </div>
      ) : null}
    </li>
  );
}
