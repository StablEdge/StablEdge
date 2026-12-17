import { useTranslation } from "react-i18next";
import type { ConnectWizardRequest } from "../connect-hub/wizard/connectWizardModel";
import { openConnectWizard } from "../connect-hub/wizard/connectWizardStore";
import {
  THIRDPARTY_FORGE_HINT_KEY,
  THIRDPARTY_FORGE_OPEN_KEY,
  type ThirdpartyForgeHint,
} from "./thirdpartyForgeHint";

/** 第三方 Skill 只从 GitHub 拉：向导直接从 GitHub 的登录开始。 */
const GITHUB_CONNECT_REQUEST: ConnectWizardRequest = { platform: "github" };

/**
 * 第三方 Skill 拉取需要代码托管账号时的提示（Q334）；原始错误详情放在悬停提示里。
 * 按钮就地打开连接向导（没连的去连、令牌失效的重新登录），不离开当前页，连好后重试即可。
 */
export function ThirdpartyForgeNotice({
  hint,
  detail,
}: {
  hint: ThirdpartyForgeHint;
  detail: string | null;
}) {
  const { t } = useTranslation("skills");
  return (
    <p
      className="flex flex-wrap items-center gap-2 text-caption text-danger"
      title={detail ?? undefined}
    >
      <span>{t(THIRDPARTY_FORGE_HINT_KEY[hint])}</span>
      <button
        type="button"
        onClick={() => openConnectWizard(GITHUB_CONNECT_REQUEST)}
        className="rounded text-brand-500 underline-offset-2 hover:underline"
      >
        {t(THIRDPARTY_FORGE_OPEN_KEY)}
      </button>
    </p>
  );
}
