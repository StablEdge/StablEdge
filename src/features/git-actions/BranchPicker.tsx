/**
 * 状态栏的分支按钮与分支面板（§4.1 / §4.7.3）：搜索、新建、切换本地分支、跟踪远程分支、
 * 在新工作树中打开，以及本项目的工作树列表（可关闭分支工作树）。
 *
 * `root` 是状态栏当前跟随的目录（可能是工作树）；`originRoot` 是原项目根，工作树相关操作都按它来，
 * 避免在工作树里再套工作树。
 */
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Check, FolderGit2, GitBranch, GitMerge, Loader2, Plus, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { GitBranchInfo, GitRemoteBranchInfo } from "../../generated/commands";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { rootKey, useGitActionsStore, type BranchTarget } from "./gitActionsStore";
import { useGitMergeStore } from "./gitMergeStore";

/** StablEdge 自建分支（Fork 工作树、子代理沙箱）的前缀：折叠到「对话分支」，只读。 */
const AGENT_BRANCH_PREFIX = "stabledge/";
const PANEL_WIDTH_PX = 320;
const PANEL_GAP_PX = 4;

const ROW =
  "group flex w-full items-center gap-2 rounded px-2 py-1 text-left text-caption transition-colors";
const ICON_BTN =
  "shrink-0 rounded p-0.5 text-fg-subtle opacity-0 transition-opacity hover:bg-surface-hover hover:text-fg group-hover:opacity-100 focus:opacity-100";

interface Props {
  root: string;
  originRoot: string;
  snapshot: MemberGitSnapshot;
}

function SectionTitle({ children }: { children: string }) {
  return (
    <div className="px-2 pb-0.5 pt-2 text-micro uppercase tracking-wide text-fg-subtle">
      {children}
    </div>
  );
}

function aheadBehind(branch: GitBranchInfo): string {
  const parts: string[] = [];
  if (branch.ahead) parts.push(`↑${branch.ahead}`);
  if (branch.behind) parts.push(`↓${branch.behind}`);
  return parts.join(" ");
}

export function BranchPicker({ root, originRoot, snapshot }: Props) {
  const { t } = useTranslation("workspace");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const key = rootKey(root);
  const busy = useGitActionsStore((s) => s.busyByRoot[key] ?? s.busyByRoot[rootKey(originRoot)]);
  const branches = useGitActionsStore((s) => s.branchesByRoot[key]);
  const worktrees = useGitActionsStore((s) => s.worktreesByRoot[rootKey(originRoot)]);
  const inWorktree = rootKey(root) !== rootKey(originRoot);
  const label = snapshot.branch || snapshot.headShort || t("files.status.gitDetached");

  useEffect(() => {
    if (!open) return;
    const store = useGitActionsStore.getState();
    void store.loadBranches(root);
    void store.loadWorktrees(originRoot);
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, root, originRoot]);

  const filter = query.trim().toLocaleLowerCase();
  const matches = (name: string) => !filter || name.toLocaleLowerCase().includes(filter);
  const { local, agent, remote } = useMemo(() => {
    const all = branches?.local ?? [];
    return {
      local: all.filter((b) => !b.name.startsWith(AGENT_BRANCH_PREFIX)),
      agent: all.filter((b) => b.name.startsWith(AGENT_BRANCH_PREFIX)),
      remote: branches?.remote ?? [],
    };
  }, [branches]);
  const exact = local.some((b) => b.name === query.trim());

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({
        left: Math.min(rect.left, window.innerWidth - PANEL_WIDTH_PX - PANEL_GAP_PX),
        bottom: window.innerHeight - rect.top + PANEL_GAP_PX,
      });
    }
    setQuery("");
    setOpen(true);
  };

  const run = (target: BranchTarget) => {
    setOpen(false);
    void useGitActionsStore.getState().requestSwitch(root, originRoot, target);
  };
  const openWorktree = (target: BranchTarget) => {
    setOpen(false);
    void useGitActionsStore.getState().openInWorktree(originRoot, target);
  };

  /** §4.8.1 合并到当前分支；游离 HEAD 时不提供。 */
  const merge = (branch: string, remote: boolean) => {
    setOpen(false);
    void useGitMergeStore.getState().merge(root, { branch, remote, stashFirst: false });
  };

  const rowAction = (label: string, icon: ReactNode, act: () => void, disabled = false) => (
    <span
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      title={label}
      aria-label={label}
      className={`${ICON_BTN} ${disabled ? "pointer-events-none !opacity-0" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        act();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.stopPropagation();
          act();
        }
      }}
    >
      {icon}
    </span>
  );
  const worktreeButton = (target: BranchTarget, disabled = false) =>
    rowAction(
      t("gitActions.openInWorktree"),
      <FolderGit2 size={12} />,
      () => openWorktree(target),
      disabled,
    );
  const mergeButton = (branch: string, remote: boolean, disabled = false) =>
    rowAction(
      t("gitActions.mergeInto", { branch: snapshot.branch ?? "" }),
      <GitMerge size={12} />,
      () => merge(branch, remote),
      disabled || !snapshot.branch,
    );

  const localRow = (branch: GitBranchInfo) => {
    const elsewhere = !branch.isCurrent && !!branch.checkedOutAt;
    return (
      <button
        key={branch.name}
        type="button"
        disabled={branch.isCurrent || elsewhere}
        title={elsewhere ? t("gitActions.branchInUse", { path: branch.checkedOutAt }) : branch.name}
        onClick={() => run({ branch: branch.name, create: false, track: null })}
        className={`${ROW} enabled:hover:bg-surface-hover disabled:cursor-default ${
          elsewhere ? "text-fg-subtle" : "text-fg"
        }`}
      >
        <span className="w-3 shrink-0">{branch.isCurrent ? <Check size={12} /> : null}</span>
        <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        {elsewhere ? (
          <span className="shrink-0 text-micro">{t("gitActions.inOtherWorktree")}</span>
        ) : null}
        {branch.upstreamGone ? (
          <span className="shrink-0 text-micro text-warning">{t("gitActions.upstreamGone")}</span>
        ) : (
          <span className="shrink-0 text-micro text-fg-subtle">{aheadBehind(branch)}</span>
        )}
        {mergeButton(branch.name, false, branch.isCurrent)}
        {worktreeButton({ branch: branch.name, create: false, track: null }, branch.isCurrent)}
      </button>
    );
  };

  const remoteRow = (branch: GitRemoteBranchInfo) => {
    const target = { branch: branch.branch, create: true, track: branch.name };
    return (
      <button
        key={branch.name}
        type="button"
        title={t("gitActions.trackRemote", { name: branch.name })}
        onClick={() => run(target)}
        className={`${ROW} text-fg hover:bg-surface-hover`}
      >
        <span className="w-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        {mergeButton(branch.name, true)}
        {worktreeButton(target)}
      </button>
    );
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="git-branch-picker"
        onClick={toggle}
        title={t("gitActions.switchBranchTitle", { branch: label })}
        className="flex min-w-0 items-center gap-1 rounded px-1 hover:bg-surface-hover hover:text-fg"
      >
        {busy ? (
          <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <GitBranch size={12} className="shrink-0" aria-hidden="true" />
        )}
        <span className="max-w-48 truncate">{label}</span>
        {inWorktree ? (
          <span className="shrink-0 text-fg-subtle">· {t("gitActions.worktreeBadge")}</span>
        ) : null}
      </button>
      {open && anchor ? (
        <div
          ref={panelRef}
          data-testid="git-branch-panel"
          style={{ left: anchor.left, bottom: anchor.bottom, width: PANEL_WIDTH_PX }}
          className="fixed z-50 flex max-h-[60vh] flex-col rounded-lg border border-line bg-surface-elevated p-1 text-fg shadow-lg"
        >
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("gitActions.searchPlaceholder")}
            className="mb-1 w-full rounded border border-line bg-surface px-2 py-1 text-caption outline-none focus:border-brand-500"
          />
          <div className="min-h-0 flex-1 overflow-auto">
            {query.trim() && !exact ? (
              <button
                type="button"
                data-testid="git-branch-create"
                onClick={() => run({ branch: query.trim(), create: true, track: null })}
                className={`${ROW} text-fg hover:bg-surface-hover`}
              >
                <Plus size={12} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {t("gitActions.createBranch", { name: query.trim() })}
                </span>
                {worktreeButton({ branch: query.trim(), create: true, track: null })}
              </button>
            ) : null}
            {!branches ? (
              <div className="flex items-center gap-1 px-2 py-2 text-caption text-fg-muted">
                <Loader2 size={12} className="animate-spin" /> {t("gitActions.loading")}
              </div>
            ) : null}
            {local.some((b) => matches(b.name)) ? (
              <>
                <SectionTitle>{t("gitActions.localBranches")}</SectionTitle>
                {local.filter((b) => matches(b.name)).map(localRow)}
              </>
            ) : null}
            {remote.some((b) => matches(b.name)) ? (
              <>
                <SectionTitle>{t("gitActions.remoteBranches")}</SectionTitle>
                {remote.filter((b) => matches(b.name)).map(remoteRow)}
              </>
            ) : null}
            {agent.some((b) => matches(b.name)) ? (
              <details className="px-0">
                <summary className="cursor-pointer px-2 pt-2 text-micro text-fg-subtle">
                  {t("gitActions.agentBranches", { count: agent.length })}
                </summary>
                {agent
                  .filter((b) => matches(b.name))
                  .map((b) => (
                    <div key={b.name} className={`${ROW} text-fg-subtle`} title={b.name}>
                      <span className="w-3 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{b.name}</span>
                    </div>
                  ))}
              </details>
            ) : null}
            {worktrees && worktrees.length > 0 ? (
              <>
                <SectionTitle>{t("gitActions.worktrees")}</SectionTitle>
                {worktrees.map((w) => (
                  <div key={w.id} className={`${ROW} text-fg`} title={w.dir}>
                    <FolderGit2 size={12} className="shrink-0 text-fg-subtle" />
                    <span className="min-w-0 flex-1 truncate">{w.branch}</span>
                    {w.dirty ? (
                      <span className="shrink-0 text-micro text-warning">
                        {t("gitActions.worktreeDirty")}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-micro text-fg-subtle">
                      {w.kind === "fork"
                        ? t("gitActions.worktreeFork")
                        : t("gitActions.worktreeBound", { count: w.boundThreads.length })}
                    </span>
                    {w.kind === "user_branch" ? (
                      <button
                        type="button"
                        title={t("gitActions.closeWorktree")}
                        aria-label={t("gitActions.closeWorktree")}
                        onClick={() =>
                          void useGitActionsStore.getState().closeWorktree(originRoot, w.id)
                        }
                        className="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-surface-hover hover:text-fg"
                      >
                        <X size={11} />
                      </button>
                    ) : null}
                  </div>
                ))}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
