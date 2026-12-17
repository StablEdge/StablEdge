/**
 * 提交弹窗的文件列表：按修改时间或顶层目录分组，未跟踪的构建产物 / 缓存单独折叠在最后
 *（默认不勾选，「全选」也不包含它们）。点文件名在编辑区打开（编辑器按 HEAD 基线显示 diff），
 * 弹窗收起，勾选和提交信息留在 store 里，再打开时还原。完成合并模式只读。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { GitChange } from "../../generated/commands";
import { type CommitGroupMode, ROOT_FOLDER_KEY } from "./commitFileConstants";
import { CommitFileGroup, TriStateCheckbox } from "./CommitFileGroup";
import { groupCommitChanges } from "./commitFileGroups";
import { type CommitDraft, checkState, useGitPublishStore } from "./gitPublishStore";

/** 分组方式在弹窗开关之间保留（会话内）。 */
const useGroupMode = create<{ mode: CommitGroupMode }>(() => ({ mode: "time" }));

const MODES: readonly CommitGroupMode[] = ["time", "folder"];
/** 产物区整体的折叠键（与目录键不冲突：目录键不含这个前缀）。 */
const ARTIFACTS_KEY = "\0artifacts";
const ARTIFACT_PREFIX = "\0artifact:";

const MODE_BTN = "rounded px-1.5 py-0.5 text-caption transition-colors";

export function CommitFileList({
  root,
  changes,
  draft,
  readOnly,
  onOpenFile,
}: {
  root: string;
  changes: readonly GitChange[];
  draft: CommitDraft | undefined;
  readOnly: boolean;
  onOpenFile: () => void;
}) {
  const { t } = useTranslation("workspace");
  const store = useGitPublishStore.getState;
  const mode = useGroupMode((s) => s.mode);
  const groups = useMemo(() => groupCommitChanges(root, changes, mode), [root, changes, mode]);
  // 记录「与默认不同」的折叠状态：普通分组默认展开，产物区和产物目录默认折叠。
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const regular = useMemo(() => groups.regular.flatMap((group) => group.changes), [groups]);

  if (changes.length === 0) {
    return <div className="py-3 text-caption text-fg-subtle">{t("gitActions.commit.empty")}</div>;
  }

  const toggle = (key: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const isCollapsed = (key: string, defaultCollapsed: boolean) =>
    toggled.has(key) !== defaultCollapsed;
  const folderLabel = (key: string) =>
    key === ROOT_FOLDER_KEY ? t("gitActions.commit.rootFolder") : key;
  const groupLabel = (key: string) =>
    mode === "time" ? t(`gitActions.commit.bucket.${key}`) : folderLabel(key);
  const artifactsCollapsed = isCollapsed(ARTIFACTS_KEY, true);
  const artifactChanges = groups.artifacts.flatMap((group) => group.changes);

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-line">
      <div className="flex items-center gap-2 border-b border-line px-2 py-1 text-caption text-fg-muted">
        {readOnly || regular.length === 0 ? (
          <span className="flex-1" />
        ) : (
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <TriStateCheckbox
              state={checkState(draft, regular)}
              label={t("gitActions.commit.selectAll", { count: regular.length })}
              testId="git-commit-all"
              onChange={(checked) =>
                store().setAllChecked(
                  root,
                  regular.map((change) => change.path),
                  checked,
                )
              }
            />
            <span className="min-w-0 truncate">
              {t("gitActions.commit.selectAll", { count: regular.length })}
            </span>
          </label>
        )}
        <span className="text-fg-subtle">{t("gitActions.commit.groupBy")}</span>
        <span role="group" aria-label={t("gitActions.commit.groupBy")} className="flex gap-0.5">
          {MODES.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              data-testid={`git-commit-mode-${value}`}
              onClick={() => useGroupMode.setState({ mode: value })}
              className={`${MODE_BTN} ${
                mode === value
                  ? "bg-surface-active text-fg"
                  : "text-fg-muted hover:bg-surface-hover hover:text-fg"
              }`}
            >
              {t(`gitActions.commit.mode.${value}`)}
            </button>
          ))}
        </span>
      </div>
      <ul>
        {groups.regular.map((group) => (
          <CommitFileGroup
            key={group.key}
            root={root}
            groupKey={group.key}
            label={groupLabel(group.key)}
            changes={group.changes}
            draft={draft}
            readOnly={readOnly}
            collapsed={isCollapsed(group.key, false)}
            showTime={mode === "time" ? (group.key === "today" ? "today" : "date") : null}
            onToggle={() => toggle(group.key)}
            onOpenFile={onOpenFile}
          />
        ))}
      </ul>
      {groups.artifactCount > 0 ? (
        <div data-testid="git-commit-artifacts" className="border-t border-line">
          <div className="flex items-center gap-1.5 px-2 py-1 text-caption text-fg-muted">
            {readOnly ? null : (
              <TriStateCheckbox
                state={checkState(draft, artifactChanges)}
                label={t("gitActions.commit.artifacts", { count: groups.artifactCount })}
                testId="git-commit-artifacts-check"
                onChange={(checked) =>
                  store().setAllChecked(
                    root,
                    artifactChanges.map((change) => change.path),
                    checked,
                  )
                }
              />
            )}
            <button
              type="button"
              aria-expanded={!artifactsCollapsed}
              data-testid="git-commit-artifacts-toggle"
              onClick={() => toggle(ARTIFACTS_KEY)}
              className="min-w-0 flex-1 text-left hover:text-fg"
            >
              <span className="block truncate">
                {t("gitActions.commit.artifacts", { count: groups.artifactCount })}
              </span>
              <span className="block truncate text-micro text-fg-subtle">
                {t("gitActions.commit.artifactsHint")}
              </span>
            </button>
          </div>
          {artifactsCollapsed ? null : (
            <ul>
              {groups.artifacts.map((group) => (
                <CommitFileGroup
                  key={group.key}
                  root={root}
                  groupKey={group.key}
                  label={folderLabel(group.key)}
                  changes={group.changes}
                  draft={draft}
                  readOnly={readOnly}
                  collapsed={isCollapsed(ARTIFACT_PREFIX + group.key, true)}
                  showTime={null}
                  onToggle={() => toggle(ARTIFACT_PREFIX + group.key)}
                  onOpenFile={onOpenFile}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
