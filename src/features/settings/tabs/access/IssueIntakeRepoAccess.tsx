/**
 * 设置页「派任务 › GitHub」的仓库公开 / 私有切换（Q308）：每个仓库一行。
 * 校验连接回报这是 GitHub 上的公开仓库时只提示「要允许外部人员提单吗？」，不自动开启；
 * GitHub 上是私有仓库时「公开」置灰。
 */
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SegmentedChoice } from "../../../../shared/ui/SegmentedChoice";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import {
  EXTERNAL_RISK_REPO_KEY,
  EXTERNAL_RISK_REPO_TEST_ID,
  INTAKE_PUBLIC_REPO_ENABLED,
} from "../../../issues/intake/externalRiskConstants";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { parseList } from "../../../issues/intake/intakeLogic";
import {
  REPO_ACCESS_PRIVATE,
  REPO_ACCESS_PUBLIC,
  accessOf,
  githubPrivateOf,
  withRepoAccess,
  type RepoAccess,
  type RepoAccessDraft,
} from "./repoAccess";

const P = INTAKE_SETTINGS_I18N_PREFIX;

export function IssueIntakeRepoAccess({
  repos,
  value,
  onChange,
}: {
  /** 草稿里的仓库文本（一行一个）。 */
  repos: string;
  value: RepoAccessDraft;
  onChange: (next: RepoAccessDraft) => void;
}) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const check = useIntakeStore((state) => state.checks.github);
  const list = parseList(repos);
  if (!INTAKE_PUBLIC_REPO_ENABLED || list.length === 0) return null;
  const anyPublic = list.some((repo) => accessOf(value, repo) === REPO_ACCESS_PUBLIC);
  return (
    <div className="space-y-2 px-4 py-3" data-testid="intake-repo-access">
      <span className="block text-body font-medium text-fg">{t(`${P}.repoAccess`)}</span>
      <span className="block text-caption text-fg-muted">{t(`${P}.repoAccessHint`)}</span>
      {anyPublic && (
        <InlineAlert tone="warning" data-testid={EXTERNAL_RISK_REPO_TEST_ID}>
          {t(EXTERNAL_RISK_REPO_KEY)}
        </InlineAlert>
      )}
      {list.map((repo) => {
        const access = accessOf(value, repo);
        const githubPrivate = githubPrivateOf(check, repo);
        return (
          <div key={repo} className="space-y-1" data-testid={`intake-repo-access-${repo}`}>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate font-mono text-caption text-fg">{repo}</span>
              <SegmentedChoice<RepoAccess>
                compact
                ariaLabel={t(`${P}.repoAccessAria`, { repo })}
                value={access}
                options={[
                  { value: REPO_ACCESS_PRIVATE, label: t(`${P}.repoAccessPrivate`) },
                  {
                    value: REPO_ACCESS_PUBLIC,
                    label: t(`${P}.repoAccessPublic`),
                    disabled: githubPrivate === true && access !== REPO_ACCESS_PUBLIC,
                    disabledHint: t(`${P}.repoAccessPrivateOnGithub`),
                  },
                ]}
                onChange={(next) => onChange(withRepoAccess(value, repo, next))}
              />
            </div>
            {githubPrivate === false && access === REPO_ACCESS_PRIVATE && (
              <p className="text-caption text-fg-muted">{t(`${P}.repoAccessPublicPrompt`)}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
