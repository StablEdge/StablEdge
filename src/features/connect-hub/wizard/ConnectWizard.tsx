/**
 * 连接向导的外壳：先把平台目录和已连接的账号读齐（读的时候显示等待，读不到给重试），
 * 读齐了才交给 `ConnectWizardFlow` 决定从哪一步开始。
 */
import { useTranslation } from "react-i18next";
import type { ConnectPlatformId } from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { CHAT_BUTTON_GHOST_CLASS } from "../../chat/surface/chatSurfaceStyles";
import type { ChannelKind } from "../../remote-control/channelCatalog";
import { HUB_I18N_NAMESPACES, platformNameKey } from "../connectHubModel";
import { HubButton } from "../ConnectHubParts";
import {
  CONNECT_WIZARD_HEIGHT_CLASS,
  CONNECT_WIZARD_WIDTH_CLASS,
  ConnectWizardFlow,
} from "./ConnectWizardFlow";
import { wizardTitleKey, type ConnectWizardRequest } from "./connectWizardModel";
import { useConnectWizardData } from "./useConnectWizardData";

const LOADING_SPINNER_SIZE = 14;

export function ConnectWizard({
  request,
  onPickChannel,
  onClose,
}: {
  request: ConnectWizardRequest;
  /** 选了 IM 平台：换成远端控制的添加渠道向导。 */
  onPickChannel: (platform: ConnectPlatformId, kind: ChannelKind) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const { data, retry } = useConnectWizardData();

  if (data.status === "ready") {
    return (
      <ConnectWizardFlow
        request={request}
        platforms={data.platforms}
        onPickChannel={onPickChannel}
        onClose={onClose}
      />
    );
  }

  const platform = request.platform ?? null;
  return (
    <AppModal
      onClose={onClose}
      widthClassName={CONNECT_WIZARD_WIDTH_CLASS}
      heightClassName={CONNECT_WIZARD_HEIGHT_CLASS}
    >
      <AppModalHeader
        title={t(wizardTitleKey(request.capability, platform !== null), {
          name: platform ? t(platformNameKey(platform)) : "",
        })}
        closeLabel={t("connectHub.wizard.close")}
      />
      <AppModalBody>
        {data.status === "failed" ? (
          <div
            data-testid="connect-wizard-load-error"
            role="alert"
            className="flex items-center gap-2 text-caption text-danger"
          >
            <span className="min-w-0 flex-1">{t("connectHub.wizard.loadFailed")}</span>
            <HubButton testId="connect-wizard-retry" onClick={retry}>
              {t("connectHub.retry")}
            </HubButton>
          </div>
        ) : (
          <div
            data-testid="connect-wizard-loading"
            role="status"
            className="flex items-center gap-2 text-caption text-fg-subtle"
          >
            <RingSpinner size={LOADING_SPINNER_SIZE} /> {t("connectHub.wizard.loading")}
          </div>
        )}
      </AppModalBody>
      <AppModalFooter className="items-center">
        <button
          type="button"
          data-testid="connect-wizard-cancel"
          onClick={onClose}
          className={CHAT_BUTTON_GHOST_CLASS}
        >
          {t("connectHub.wizard.cancel")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
