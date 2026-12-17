import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../shared/ui/icons";
import type { ChannelConfig, RemotePermission } from "../../generated/commands";
import { restartConnector } from "../../api/channel";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { isValidProxyUrl } from "./channelProxy";
import { OFFERED_CHANNELS, type ChannelKind } from "./channelCatalog";
import { channelSecretReady } from "./channelSecret";
import { ConnectionTestRow } from "./ConnectionTestRow";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  RC_HINT_CLASS,
} from "./remoteControlStyles";
import { useConnectionTest } from "./useConnectionTest";
import { useWizardSave } from "./useWizardSave";
import { WizardChannelPicker } from "./WizardChannelPicker";
import { WizardConfigurationStep, newAccountDraft } from "./WizardConfigurationStep";
import { WizardFirstMessageStep } from "./WizardFirstMessageStep";

type Step = 1 | 2 | 3;
const STEPS: Step[] = [1, 2, 3];

/**
 * 添加渠道向导（UI 稿 11-06）：居中模态窗、固定高度，三步——选择渠道 → 配置并测试 → 第一条消息。
 *
 * - 第 1 步点磁贴直接进下一步；规划中的渠道灰着不可点；已有飞书账号时飞书磁贴灰掉（M8 / M15）。
 * - 第 2 步「测试连接」通过才能「保存并继续」，也留「跳过测试，先保存」（H10）。宿主还没有按账号
 *   测试的命令，测试 = 先保存、重启连接器、看 10 秒状态（`useConnectionTest`）。
 * - 退回上一步不清空已填内容（M9）；换了渠道才清空。
 * - 第 3 步等对方发来第一条；「先问我」的账号就地放行。
 */
export function RemoteControlSetupWizard({
  onClose,
  onConfigured,
  initialKind,
  onOpenMobile,
}: {
  onClose: () => void;
  onConfigured: (config: ChannelConfig) => void;
  initialKind?: ChannelKind;
  /** 「最快」一组的手机端：给了才显示，点了关向导、开手机面板。 */
  onOpenMobile?: () => void;
}) {
  const { t } = useTranslation("kb");
  const [step, setStep] = useState<Step>(initialKind ? 2 : 1);
  // 初值取"提供接入的第一个渠道"：任何渠道都可能被摘出向导，写死 kind 会默认落在选不到的渠道上。
  const [kind, setKind] = useState<ChannelKind>(initialKind ?? OFFERED_CHANNELS[0].kind);
  const [accountId, setAccountId] = useState("");
  const [secret, setSecret] = useState("");
  // 默认最小档：接入时不该因为一路点下一步就把机器交出去。
  const [permission, setPermission] = useState<RemotePermission>("read-only");
  const [modelKey, setModelKey] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [arrived, setArrived] = useState(false);
  const [error, setError] = useState<ChannelFailure | null>(null);
  const { saved, persist } = useWizardSave(onConfigured);
  const entry = OFFERED_CHANNELS.find((item) => item.kind === kind) ?? OFFERED_CHANNELS[0];
  const qrLogin = entry.qrLogin ?? false;
  const test = useConnectionTest(entry.provider ?? "", accountId.trim());
  // 扫码这条路没有可填的字段：账号 id 是扫码确认时服务端给的，凭据压根不经过前端。
  const formReady =
    entry.provider !== null &&
    modelKey.length > 0 &&
    isValidProxyUrl(proxyUrl) &&
    (qrLogin
      ? accountId.length > 0
      : accountId.trim().length > 0 && channelSecretReady(entry, secret));

  const account = useMemo(
    () => newAccountDraft(entry, { accountId, permission, modelKey, proxyUrl }),
    [accountId, entry, permission, modelKey, proxyUrl],
  );

  /** 表单一改，上一次的测试结论就不作数了。 */
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      test.reset();
    };

  const pick = (next: ChannelKind) => {
    if (next !== kind) {
      setAccountId("");
      setSecret("");
      setProxyUrl("");
      test.reset();
    }
    setKind(next);
    setError(null);
    setStep(2);
  };

  const goBack = () => {
    setError(null);
    // 扫码那一屏回来会重新取码，上一次确认的会话随之作废：留着 bot id 会让「保存并继续」亮着，
    // 然后在建号时撞上一个查不出来的 NO_SESSION。其它渠道的填写都留着（M9）。
    if (qrLogin && !saved) setAccountId("");
    test.reset();
    setStep(1);
  };

  const draft = () => ({ entry, account, scannedId: accountId, secret, permission, modelKey });

  const runTest = async () => {
    if (!formReady || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { account: stored } = await persist(draft());
      setBusy(false);
      await test.run({ provider: stored.provider, accountId: stored.account_id });
    } catch (reason) {
      setError(channelFailureOf(reason));
      setBusy(false);
    }
  };

  /** 「保存并继续」（测过且通过）和「跳过测试，先保存」走同一条：落盘后让连接器带上新账号。 */
  const saveAndContinue = async () => {
    if (!formReady || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { changed } = await persist(draft());
      // 测试通过时连接器已经带着这份配置重启过；没再改过就不必重启第二次。
      if (changed || test.state.phase !== "ok") await restartConnector();
      setStep(3);
    } catch (reason) {
      setError(channelFailureOf(reason));
    } finally {
      setBusy(false);
    }
  };

  const onArrived = useCallback(() => setArrived(true), []);
  const tested = test.state.phase === "ok";
  // 扫码渠道扫完就是测过了：凭据由微信当场下发，没有能填错的字段。
  const canContinue = formReady && !busy && (tested || qrLogin);

  const footer =
    step === 1 ? (
      <>
        <span className={`${RC_HINT_CLASS} mr-auto`}>{t("channel.wizard.pickHint")}</span>
        <button type="button" onClick={onClose} className={CHAT_BUTTON_GHOST_CLASS}>
          {t("channel.mobile.cancel")}
        </button>
      </>
    ) : step === 2 ? (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={goBack}
          className={`${CHAT_BUTTON_GHOST_CLASS} mr-auto`}
        >
          {t("channel.wizard.back")}
        </button>
        {!tested && !qrLogin && (
          <button
            type="button"
            disabled={!formReady || busy}
            onClick={() => void saveAndContinue()}
            className="text-caption text-fg-muted underline-offset-2 hover:text-fg-secondary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("channel.wizard.skipTest")}
          </button>
        )}
        <button
          type="button"
          disabled={!canContinue}
          onClick={() => void saveAndContinue()}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {t("channel.wizard.saveAndContinue")}
        </button>
      </>
    ) : (
      <>
        {!arrived && (
          <button type="button" onClick={onClose} className={`${CHAT_BUTTON_GHOST_CLASS} ml-auto`}>
            {t("channel.wizard.later")}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className={`${CHAT_BUTTON_PRIMARY_CLASS} ${arrived ? "ml-auto" : ""}`}
        >
          {t(arrived ? "channel.wizard.done" : "channel.wizard.finishNow")}
        </button>
      </>
    );

  return (
    <AppModal onClose={onClose} widthClassName="w-modal-lg" heightClassName="h-modal-lg">
      <AppModalHeader
        title={
          step === 1
            ? t("channel.wizard.title")
            : t("channel.wizard.titleFor", { channel: t(`channel.flow.${kind}.name`) })
        }
        closeLabel={t("channel.mobile.close")}
      >
        <WizardSteps current={step} />
      </AppModalHeader>
      <AppModalBody scrollable={step !== 2} className="flex flex-col">
        <div className="min-h-0 flex-1">
          {step === 1 && <WizardChannelPicker onPick={pick} onOpenMobile={onOpenMobile} />}
          {step === 2 && (
            <WizardConfigurationStep
              kind={kind}
              accountId={accountId}
              secret={secret}
              permission={permission}
              modelKey={modelKey}
              proxyUrl={proxyUrl}
              onAccountId={edit(setAccountId)}
              onSecret={edit(setSecret)}
              onPermission={edit(setPermission)}
              onModelKey={edit(setModelKey)}
              onProxyUrl={edit(setProxyUrl)}
              onScanConfirmed={setAccountId}
              testRow={
                qrLogin ? null : (
                  <ConnectionTestRow
                    className=""
                    state={test.state}
                    busy={busy}
                    disabled={!formReady}
                    hintKey={
                      entry.direction === "sendOnly"
                        ? "channel.test.webhookHint"
                        : "channel.wizard.testRequired"
                    }
                    onRun={() => void runTest()}
                  />
                )
              }
            />
          )}
          {step === 3 && saved && (
            <WizardFirstMessageStep
              entry={entry}
              account={saved}
              onConfigured={onConfigured}
              onArrived={onArrived}
            />
          )}
        </div>
        {error && <ChannelErrorNotice failure={error} className="mt-3 shrink-0" />}
      </AppModalBody>
      <AppModalFooter className="items-center">{footer}</AppModalFooter>
    </AppModal>
  );
}

function WizardSteps({ current }: { current: Step }) {
  const { t } = useTranslation("kb");
  return (
    <ol className="mt-2 flex items-center gap-2" aria-label={t("channel.wizard.progress")}>
      {STEPS.map((number) => {
        const active = number === current;
        const done = number < current;
        return (
          <li
            key={number}
            aria-current={active ? "step" : undefined}
            className={`flex items-center gap-1.5 text-caption ${
              active ? "font-medium text-fg" : done ? "text-fg-secondary" : "text-fg-subtle"
            }`}
          >
            {number > 1 && <span aria-hidden className="mr-0.5 h-px w-5 bg-chat-divider" />}
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-full font-mono text-micro ${
                active ? "bg-brand text-on-accent" : "bg-chat-block"
              }`}
            >
              {done ? <Check size={10} /> : number}
            </span>
            {t(`channel.wizard.step.${number}`)}
          </li>
        );
      })}
    </ol>
  );
}
