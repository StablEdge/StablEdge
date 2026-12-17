/**
 * 状态栏 CI/CD 徽标（方案 §4.0 / §4.2）：始终显示**本地 HEAD** 的运行汇总，点击展开弹层。
 *
 * 挂载、切换仓库 / 提交、窗口获得焦点时各查一次；运行中的变化由宿主跟踪器经
 * `cicd_run_updated` 推送（见 `cicdEvents.ts`），前端不定时轮询。
 * 没连账号时显示灰色徽标，弹层里引导用连接向导连账号；项目没有可识别的远端、平台不提供
 * CI 接口时不显示（Gitee 仍由 `ForgeBadges` 展示汇总）。
 */
import { useEffect, useState } from "react";
import { CircleDashed, Link2Off, UserRoundCog } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdProjectStatus } from "../../generated/commands";
import { DropdownShell } from "../../shared/ui/overlay";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { rootKey } from "../git-actions/gitActionsNotice";
import { CicdPopover } from "./CicdPopover";
import { STATE_ICON, stateIconClass } from "./cicdIcons";
import { commitKey, STATE_TONE } from "./cicdLogic";
import { useCicdStore } from "./cicdStore";

const CHIP = "flex shrink-0 items-center gap-1 rounded px-1 hover:bg-surface-hover hover:text-fg";

/** 徽标出现的项目状态：已对齐、需要为项目选账号、还没连账号。 */
const VISIBLE: ReadonlySet<CicdProjectStatus> = new Set<CicdProjectStatus>([
  "ready",
  "account_choice",
  "account_required",
]);

export function CicdBadge({ root, snapshot }: { root: string; snapshot: MemberGitSnapshot }) {
  const { t } = useTranslation("workspace");
  const [open, setOpen] = useState(false);
  const commit = snapshot.headCommit;
  const project = useCicdStore((s) => s.projects[rootKey(root)]);
  const status = useCicdStore((s) => (commit ? s.commits[commitKey(root, commit)] : undefined));
  const ready = project?.status === "ready";
  const noAccount = project?.status === "account_required";

  useEffect(() => {
    if (!snapshot.hasRemote) return;
    const refresh = () => {
      void useCicdStore
        .getState()
        .loadProject(root)
        .then((next) => {
          if (next?.status === "ready" && commit)
            void useCicdStore.getState().loadCommit(root, commit);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [root, commit, snapshot.hasRemote]);

  if (!snapshot.hasRemote || !project || !VISIBLE.has(project.status)) return null;

  const overall = ready ? (status?.overall ?? null) : null;
  const Icon = noAccount
    ? Link2Off
    : !ready
      ? UserRoundCog
      : overall
        ? STATE_ICON[overall]
        : CircleDashed;
  const tone = noAccount
    ? "text-fg-subtle"
    : !ready
      ? "text-warning"
      : overall
        ? STATE_TONE[overall]
        : "";
  const title = noAccount
    ? t("cicd.badge.accountRequired")
    : !ready
      ? t("cicd.badge.accountChoice")
      : overall
        ? t(`cicd.state.${overall}`)
        : t("cicd.badge.noRuns");

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      placement="top-start"
      role="dialog"
      offset={6}
      className="w-96 overflow-y-auto rounded-lg border border-line bg-surface-elevated text-body text-fg shadow-lg"
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          data-testid="cicd-badge"
          title={title}
          aria-expanded={open}
          className={`${CHIP} ${tone}`}
        >
          <Icon
            size={11}
            aria-hidden="true"
            className={overall ? stateIconClass(overall) : undefined}
          />
          <span>{t("cicd.badge.label")}</span>
        </button>
      )}
    >
      <CicdPopover
        root={root}
        snapshot={snapshot}
        project={project}
        status={status ?? null}
        onClose={() => setOpen(false)}
      />
    </DropdownShell>
  );
}
