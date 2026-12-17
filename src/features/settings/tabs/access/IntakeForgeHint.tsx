import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import type { ConnectWizardRequest } from "../../../connect-hub/wizard/connectWizardModel";
import { openConnectWizard } from "../../../connect-hub/wizard/connectWizardStore";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../ui/settingsStyles";

const P = INTAKE_SETTINGS_I18N_PREFIX;

/** 接单回执用 github.com 的代码托管账号发：向导按「派任务进来」这项能力开，只认 github.com 的账号。 */
const INTAKE_CONNECT_REQUEST: ConnectWizardRequest = {
  platform: "github",
  capability: "issue_intake",
};

/**
 * 接单回执缺代码托管账号（或无法确认）的提示 + 「去连接」入口（Q301）。只提示，不挡保存。
 * 「去连接」就地打开连接向导，不离开这一页；连好后再点一次校验。
 */
export function IntakeForgeHint({ messageKey, testId }: { messageKey: string; testId: string }) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  return (
    <InlineAlert tone="warning" role="status">
      <div className="space-y-1" data-testid={testId}>
        <p>{t(messageKey)}</p>
        <button
          type="button"
          onClick={() => openConnectWizard(INTAKE_CONNECT_REQUEST)}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t(`${P}.openForge`)}
        </button>
      </div>
    </InlineAlert>
  );
}
