/**
 * 未连账号引导（项目状态 `account_required`）：说明要连哪个主机的账号，按钮打开连接向导
 *（平台、服务器地址按项目带上），连上后弹层所在的徽标自己更新。用在状态栏弹层。
 */
import { Link2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdProject } from "../../generated/commands";
import { connectProjectAccount } from "./cicdNav";

interface Props {
  /** 弹层所在的仓库根（与读项目状态时用的同一个）。 */
  root: string;
  project: Pick<CicdProject, "host" | "platform">;
  /** 打开向导后（弹层用来收起）。 */
  onNavigate?: () => void;
}

export function CicdAccountPrompt({ root, project, onNavigate }: Props) {
  const { t } = useTranslation("workspace");
  return (
    <div data-testid="cicd-account-prompt" className="space-y-2">
      <p className="text-body text-fg">
        {project.host
          ? t("cicd.connect.title", { host: project.host })
          : t("cicd.connect.titleNoHost")}
      </p>
      <p className="text-caption text-fg-muted">{t("cicd.connect.hint")}</p>
      <button
        type="button"
        data-testid="cicd-connect-account"
        onClick={() => {
          connectProjectAccount(root, project);
          onNavigate?.();
        }}
        className="flex items-center gap-1.5 rounded-md bg-brand px-2.5 py-1 text-caption font-medium text-on-accent transition-colors hover:bg-brand-hover"
      >
        <Link2 size={12} aria-hidden="true" />
        {t("cicd.connect.action")}
      </button>
    </div>
  );
}
