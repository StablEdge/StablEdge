/**
 * 向导的登录步（任务平台）：飞书项目的插件凭据就在这里填。
 *
 * 表单用任务同步现成的 `IssueSyncCredentialForm`（字段由宿主给，凭据直接进系统凭据管理器），
 * 不另画一套。向导只管凭据；选空间、选工作项类型和检查仍在「任务同步」设置里做，存好后页脚给入口。
 * 任务同步里读不到这个平台（没读到、当前版本不提供）时退回到一句说明，页脚带去设置页。
 *
 * 开头那段说明按平台取（`connectHub.wizard.trackerIntro.<平台>`），飞书项目这段是占位文案，等后台
 * 创建步骤的截图（Q-156）到了再改。
 */
import { useTranslation } from "react-i18next";
import { CheckCircle2 } from "../../../shared/ui/icons";
import type { ConnectPlatformId, IssueSyncPlatformInfo } from "../../../generated/commands";
import { IssueSyncCredentialForm } from "../../issues/sync/IssueSyncCredentialForm";
import { hasCredential } from "../../issues/sync/issueSyncLogic";
import { HUB_I18N_NAMESPACES, platformNameKey } from "../connectHubModel";
import { isMacOS } from "../../../platform/os";

const STATUS_ICON_SIZE = 14;
/** 存过的字段变了就重建表单，清掉占位提示的旧状态（与任务同步设置页同一做法）。 */
const STORED_FIELDS_SEPARATOR = ",";
const INTRO_KEY_PREFIX = "connectHub.wizard.trackerIntro";
/** 说明里提到「系统凭据管理器」的平台：macOS 改取 `<平台>Mac`（钥匙串），Windows 原文不变。 */
const INTRO_MAC_OVERRIDES: ReadonlySet<string> = new Set(["feishu_project"]);

/** 开头说明的词条，按平台取。 */
function trackerIntroKey(platform: string, mac: boolean = isMacOS()): string {
  const base = `${INTRO_KEY_PREFIX}.${platform}`;
  return mac && INTRO_MAC_OVERRIDES.has(platform) ? `${base}Mac` : base;
}

export function ConnectWizardTrackerStep({
  platform,
  info,
  saved,
  onSaved,
}: {
  platform: ConnectPlatformId;
  /** 这个平台在任务同步里的状态；为 `null` 时没法在这里填。 */
  info: IssueSyncPlatformInfo | null;
  /** 这一次向导里存过凭据。 */
  saved: boolean;
  onSaved: () => void;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);

  if (!info) {
    return (
      <p data-testid="connect-wizard-tracker" className="text-body text-fg-secondary">
        {t("connectHub.wizard.tracker.hint", { name: t(platformNameKey(platform)) })}
      </p>
    );
  }

  const connected = hasCredential(info);
  return (
    <div data-testid="connect-wizard-tracker" className="space-y-4">
      <p className="text-body text-fg-secondary">{t(trackerIntroKey(info.platform))}</p>
      {connected ? (
        <div
          data-testid="connect-wizard-tracker-connected"
          data-state={saved ? "saved" : "connected"}
          className="flex items-start gap-2 text-caption text-fg-muted"
        >
          <CheckCircle2
            size={STATUS_ICON_SIZE}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-success"
          />
          <span className="min-w-0">
            {t(saved ? "connectHub.wizard.tracker.saved" : "connectHub.wizard.tracker.connected")}
          </span>
        </div>
      ) : null}
      <IssueSyncCredentialForm
        key={info.storedFields.join(STORED_FIELDS_SEPARATOR)}
        info={info}
        onSaved={onSaved}
      />
    </div>
  );
}
