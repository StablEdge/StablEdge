/**
 * 连接向导的主体（数据读齐之后）：选平台 → 登录 → 选仓库。
 *
 * - 已经知道平台的从登录开始；已经连接、又不用再选账号的，登录也跳过，直接选仓库；
 * - 不是为了任务同步来的没有第三步，登录完就是「完成」；
 * - IM 平台交给远端控制现有的添加渠道向导（`onPickChannel`，由宿主组件换过去）；
 * - 飞书项目的插件凭据在登录步里填（`ConnectWizardTrackerStep`，用任务同步现成的表单）；存好后
 *   页脚带去「任务同步」选空间并检查。任务同步里读不到这个平台时只说明并带过去。
 *
 * 做完把结果交给调用方的 `returnTo`；中途关掉时，已经连上过账号的也交（账号已经存下了，调用方要
 * 重读），什么都没连上的不交。离开登录步前取消进行中的设备码登录。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConnectPlatformId, ConnectPlatformView } from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { useForgeStore } from "../../git-actions/forgeStore";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { ISSUE_SYNC_PLATFORM } from "../../issues/sync/constants";
import { hasCredential } from "../../issues/sync/issueSyncLogic";
import { useIssueSyncStore } from "../../issues/sync/issueSyncStore";
import type { ChannelKind } from "../../remote-control/channelCatalog";
import { channelKindOf, HUB_I18N_NAMESPACES, platformNameKey } from "../connectHubModel";
import { bindingSettingsTab, openSettingsTab } from "../connectHubNav";
import { ConnectWizardLoginStep } from "./ConnectWizardLoginStep";
import {
  forgeAccountsOn,
  forgePlatformOf,
  hasTargetStep,
  initialStep,
  isTaskScoped,
  loginSettled,
  NOT_CONNECTED,
  previousStep,
  requestedPlatform,
  stepAfterPlatform,
  wizardSteps,
  wizardTitleKey,
  type ConnectWizardRequest,
  type WizardStep,
} from "./connectWizardModel";
import { ConnectWizardPlatformStep } from "./ConnectWizardPlatformStep";
import {
  currentLoginStatus,
  githubSyncInfo,
  loginStatusFrom,
  trackerSyncInfo,
} from "./connectWizardStatus";
import { ConnectWizardSteps } from "./ConnectWizardSteps";
import { ConnectWizardTargetStep } from "./ConnectWizardTargetStep";
import { ConnectWizardTrackerStep } from "./ConnectWizardTrackerStep";
import { useWizardDeviceFlow } from "./useWizardDeviceFlow";
import { useWizardTarget } from "./useWizardTarget";

/** 与添加渠道向导同一档尺寸：固定高度，换步骤时窗口不跳。 */
export const CONNECT_WIZARD_WIDTH_CLASS = "w-modal-lg";
export const CONNECT_WIZARD_HEIGHT_CLASS = "h-modal-lg";

const BUTTON_SPINNER_SIZE = 12;

export function ConnectWizardFlow({
  request,
  platforms,
  onPickChannel,
  onClose,
}: {
  request: ConnectWizardRequest;
  /** 平台目录（宿主的总览）。 */
  platforms: readonly ConnectPlatformView[];
  /** 选了 IM 平台：换成远端控制的添加渠道向导。 */
  onPickChannel: (platform: ConnectPlatformId, kind: ChannelKind) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const capability = request.capability;
  const accounts = useForgeStore((state) => state.accounts);
  const syncPlatforms = useIssueSyncStore((state) => state.platforms);
  const intakeSettings = useIntakeStore((state) => state.view?.settings ?? null);

  const [platform, setPlatform] = useState<ConnectPlatformId | null>(() =>
    requestedPlatform(request, platforms),
  );
  const [step, setStep] = useState<WizardStep>(() => {
    const wanted = requestedPlatform(request, platforms);
    if (!wanted) return initialStep({ capability }, NOT_CONNECTED);
    return initialStep({ platform: wanted, capability }, currentLoginStatus(wanted, capability));
  });
  /** 这一次向导里连上过几个账号；每连上一个，登录步回到「已连接」的样子（收起换账号、粘贴令牌）。 */
  const [addedCount, setAddedCount] = useState(0);
  const added = addedCount > 0;

  const forge = platform ? forgePlatformOf(platform) : null;
  const taskScoped = platform !== null && isTaskScoped(platform, capability);
  const syncInfo = githubSyncInfo(syncPlatforms);
  const trackerInfo = platform ? trackerSyncInfo(platform, syncPlatforms) : null;
  const status = platform
    ? loginStatusFrom(platform, capability, { accounts, syncPlatforms, intakeSettings })
    : NOT_CONNECTED;
  const settled = loginSettled(status, taskScoped, added);
  const currentTarget = syncInfo?.binding?.target ?? "";

  const target = useWizardTarget(
    ISSUE_SYNC_PLATFORM.GITHUB,
    request.repoHint ?? currentTarget,
    step === "target",
  );

  /** 连上了一个账号：任务侧的凭据状态要重读一次，然后能往下走就往下走。 */
  const afterLogin = async () => {
    setAddedCount((count) => count + 1);
    if (!platform) return;
    if (isTaskScoped(platform, capability)) await useIssueSyncStore.getState().refresh();
    const fresh = currentLoginStatus(platform, capability);
    setStep((current) =>
      current === "login" ? stepAfterPlatform(platform, capability, fresh) : current,
    );
  };
  const device = useWizardDeviceFlow(() => void afterLogin());

  const close = () => {
    device.cancel();
    if (platform && added) request.returnTo?.({ platform, target: null });
    onClose();
  };

  const finish = (enabledTarget: string | null) => {
    device.cancel();
    if (platform) request.returnTo?.({ platform, target: enabledTarget });
    onClose();
  };

  const pick = (next: ConnectPlatformId) => {
    const kind = channelKindOf(next);
    if (kind) {
      onPickChannel(next, kind);
      return;
    }
    setPlatform(next);
    setAddedCount(0);
    setStep(stepAfterPlatform(next, capability, currentLoginStatus(next, capability)));
  };

  const goBack = () => {
    const previous = previousStep(step);
    if (!previous) return;
    device.cancel();
    // 退回登录多半是要换账号：上一个账号列出的仓库和检查结果不能留着。
    if (step === "target") target.reset();
    setStep(previous);
  };

  const enable = async () => {
    const enabled = await target.enable();
    if (enabled !== null) finish(enabled);
  };

  // 任务平台：凭据在向导里填，选空间和检查在「任务同步」设置里。跳过去时按「中途关掉」收尾：
  // 这一次存过凭据的把结果交给调用方，没存过的不交。
  const syncTab = bindingSettingsTab("issue_sync");
  const openSyncSettings = () => {
    if (syncTab) openSettingsTab(syncTab);
    close();
  };
  const trackerNextKey =
    trackerInfo === null
      ? "connectHub.wizard.tracker.open"
      : hasCredential(trackerInfo)
        ? "connectHub.wizard.tracker.bind"
        : null;

  const ghost = (key: string, onClick: () => void, testId: string, extraClass = "") => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`${CHAT_BUTTON_GHOST_CLASS} ${extraClass}`}
    >
      {t(key)}
    </button>
  );
  const primary = (key: string, onClick: () => void, disabled = false, busy = false) => (
    <button
      type="button"
      data-testid="connect-wizard-primary"
      disabled={disabled}
      onClick={onClick}
      className={CHAT_BUTTON_PRIMARY_CLASS}
    >
      {busy ? <RingSpinner size={BUTTON_SPINNER_SIZE} /> : null}
      {t(key)}
    </button>
  );
  // 「上一步」始终靠左，右边有没有主按钮都不动。
  const back = ghost("connectHub.wizard.back", goBack, "connect-wizard-back", "mr-auto");

  const footer =
    step === "platform" ? (
      ghost("connectHub.wizard.cancel", close, "connect-wizard-cancel")
    ) : step === "target" ? (
      <>
        {back}
        {primary(
          request.returnTo
            ? "connectHub.wizard.target.enableReturn"
            : "connectHub.wizard.target.enable",
          () => void enable(),
          !target.canEnable,
          target.saving,
        )}
      </>
    ) : !forge ? (
      <>
        {back}
        {syncTab && trackerNextKey ? primary(trackerNextKey, openSyncSettings) : null}
      </>
    ) : (
      <>
        {back}
        {settled
          ? hasTargetStep(platform, capability)
            ? primary("connectHub.wizard.next", () => setStep("target"))
            : primary("connectHub.wizard.done", () => finish(null))
          : null}
      </>
    );

  return (
    <AppModal
      onClose={close}
      widthClassName={CONNECT_WIZARD_WIDTH_CLASS}
      heightClassName={CONNECT_WIZARD_HEIGHT_CLASS}
    >
      <AppModalHeader
        title={t(wizardTitleKey(capability, platform !== null), {
          name: platform ? t(platformNameKey(platform)) : "",
        })}
        closeLabel={t("connectHub.wizard.close")}
      >
        <ConnectWizardSteps steps={wizardSteps(platform, capability)} current={step} />
      </AppModalHeader>
      <AppModalBody>
        {step === "platform" ? (
          <ConnectWizardPlatformStep platforms={platforms} capability={capability} onPick={pick} />
        ) : step === "target" ? (
          <ConnectWizardTargetStep
            state={target}
            platform={ISSUE_SYNC_PLATFORM.GITHUB}
            login={syncInfo?.githubCredential?.login?.trim() || null}
            currentTarget={currentTarget}
          />
        ) : forge ? (
          <ConnectWizardLoginStep
            key={`${forge}:${addedCount}`}
            platform={forge}
            taskScoped={taskScoped}
            hostHint={taskScoped ? undefined : request.hostHint}
            status={status}
            added={added}
            accounts={forgeAccountsOn(accounts, forge)}
            syncInfo={taskScoped ? syncInfo : null}
            device={device}
            onConnected={() => {
              device.cancel();
              void afterLogin();
            }}
          />
        ) : platform ? (
          <ConnectWizardTrackerStep
            platform={platform}
            info={trackerInfo}
            saved={added}
            onSaved={() => setAddedCount((count) => count + 1)}
          />
        ) : null}
      </AppModalBody>
      <AppModalFooter className="items-center">{footer}</AppModalFooter>
    </AppModal>
  );
}
