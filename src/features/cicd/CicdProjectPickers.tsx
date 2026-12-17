/**
 * 项目设置：多远端时选以哪个远端为准；同主机多个账号时选账号（选过后按项目记住）。
 * 用在状态栏弹层；没有可选项也没有错误时不渲染。
 */
import { useTranslation } from "react-i18next";
import type { CicdProject } from "../../generated/commands";
import { FIELD_SELECT_CLASS } from "../../shared/ui/fieldControlStyles";
import { rootKey } from "../git-actions/gitActionsNotice";
import { accountLabel } from "./cicdLogic";
import { useCicdStore } from "./cicdStore";

export function CicdProjectPickers({ root, project }: { root: string; project: CicdProject }) {
  const { t } = useTranslation("workspace");
  const error = useCicdStore((s) => s.projectErrors[rootKey(root)]);
  const set = (remote: string | null, account: string | null) =>
    void useCicdStore.getState().setProject(root, remote, account);
  const showRemote = project.remotes.length > 1;
  const showAccount = project.status === "account_choice" || project.candidates.length > 1;
  const readOnly = project.status === "ready" && !project.canWrite;
  if (!showRemote && !showAccount && !readOnly && !error) return null;
  return (
    <div className="mt-2 space-y-1.5">
      {showRemote ? (
        <label className="flex items-center gap-2 text-caption text-fg-secondary">
          <span className="w-12 shrink-0">{t("cicd.popover.remote")}</span>
          <select
            data-testid="cicd-remote"
            className={FIELD_SELECT_CLASS}
            value={project.remote ?? ""}
            onChange={(e) => set(e.target.value || null, project.accountKey)}
          >
            {project.remotes.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {showAccount ? (
        <label className="flex items-center gap-2 text-caption text-fg-secondary">
          <span className="w-12 shrink-0">{t("cicd.popover.account")}</span>
          <select
            data-testid="cicd-account"
            className={FIELD_SELECT_CLASS}
            value={project.accountKey ?? ""}
            onChange={(e) => set(project.remote, e.target.value || null)}
          >
            <option value="">{t("cicd.popover.accountPick")}</option>
            {project.candidates.map((key) => (
              <option key={key} value={key}>
                {accountLabel(key)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {readOnly ? <p className="text-caption text-fg-muted">{t("cicd.popover.readOnly")}</p> : null}
      {error ? (
        <p className="text-caption text-danger" title={error.detail}>
          {t(error.key, error.params)}
        </p>
      ) : null}
    </div>
  );
}
