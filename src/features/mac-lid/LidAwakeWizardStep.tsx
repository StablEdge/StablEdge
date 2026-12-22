import { Loader2, MoonStar } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { Switch } from "../../shared/ui/Switch";
import { lidApprovalPending, MAC_LID_TESTID } from "./constants";
import { BatteryThresholdChoice, LidStatusText } from "./LidAwakeControls";
import { LidApprovalRow } from "./LidApprovalRow";
import type { LidAwakeController } from "./useLidAwake";

/** 授权向导第 1 步列表末尾的一行：告诉用户下一步可以设置合盖继续工作。 */
export function LidAwakeTeaserRow({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation("settings");
  return (
    <div
      data-testid={MAC_LID_TESTID.TEASER}
      className="flex items-start gap-3 rounded-2xl border border-line bg-surface-active/40 px-4 py-3"
    >
      <div className="mt-0.5 text-fg-muted">
        <MoonStar size={18} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg">
          {t("macLid.title")}
          <span className={enabled ? "ml-2 text-brand-500" : "ml-2 text-fg-muted"}>
            {t(enabled ? "macLid.teaser.on" : "macLid.teaser.optional")}
          </span>
        </p>
        <p className="mt-1 text-caption leading-relaxed text-fg-secondary">
          {t("macLid.teaser.desc")}
        </p>
      </div>
    </div>
  );
}

/**
 * 授权向导第 2 步：合盖继续工作（独立页面）。12-17 用户定稿的样子：
 * - 一张卡片：开关行（状态只用小圆点 + 一行字）；待允许时紧跟「还差一步」一行；打开后才出现电量、过热两行。
 * - 不用彩色描边提示条，不再有插图卡、「已生效」绿框、放包里 / 输入密码这类提醒。
 * `standalone`：登录后单独弹这一步（权限已齐），不显示「第 2 步 / 共 2 步」。
 * 还没允许时主按钮是「稍后再说」（`onDone`，由调用方决定不记为已处理）。
 */
export function LidAwakeWizardStep({
  controller,
  onSkip,
  onDone,
  standalone = false,
}: {
  controller: LidAwakeController;
  onSkip: () => void;
  onDone: () => void;
  standalone?: boolean;
}) {
  const { t } = useTranslation("settings");
  const { status, busy, error, update, openLoginItems } = controller;
  const usable = Boolean(status?.supported);
  const enabled = Boolean(status?.config.enabled);
  const pending = lidApprovalPending(status);

  return (
    <div data-testid={MAC_LID_TESTID.STEP} className="flex min-h-0 flex-1 flex-col">
      <AppModalHeader
        title={t("macLid.title")}
        description={t("macLid.wizard.desc")}
        icon={<MoonStar size={20} />}
        meta={standalone ? undefined : t("macPermissions.step", { current: 2, total: 2 })}
        closeLabel={t("macPermissions.close")}
      />
      <AppModalBody>
        <div className="space-y-3">
          <div className="overflow-hidden rounded-2xl border border-line">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium text-fg">{t("macLid.title")}</p>
                {status ? (
                  <p className="mt-0.5 text-caption">
                    <LidStatusText status={status} />
                  </p>
                ) : null}
              </div>
              <div data-testid={MAC_LID_TESTID.TOGGLE} className="flex items-center gap-2">
                {busy ? <Loader2 size={14} className="animate-spin text-fg-muted" /> : null}
                <Switch
                  checked={enabled}
                  disabled={!usable || busy}
                  ariaLabel={t("macLid.title")}
                  onChange={(next) => void update({ enabled: next })}
                />
              </div>
            </div>
            {pending ? (
              <LidApprovalRow detailed busy={busy} onOpen={() => void openLoginItems()} />
            ) : null}
            {enabled ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-body font-medium text-fg">{t("macLid.threshold.title")}</p>
                    <p className="mt-0.5 text-caption text-fg-muted">
                      {t("macLid.threshold.wizardDesc")}
                    </p>
                  </div>
                  <BatteryThresholdChoice
                    value={status?.config.batteryThreshold ?? 20}
                    disabled={busy}
                    onChange={(next) => void update({ batteryThreshold: next })}
                  />
                </div>
                <div className="flex items-center justify-between gap-4 border-t border-line px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-fg">{t("macLid.thermal.title")}</p>
                    <p className="mt-0.5 text-caption text-fg-muted">
                      {t("macLid.thermal.wizardDesc")}
                    </p>
                  </div>
                  <Switch
                    checked={status?.config.thermalGuard ?? true}
                    disabled={busy}
                    ariaLabel={t("macLid.thermal.title")}
                    onChange={(next) => void update({ thermalGuard: next })}
                  />
                </div>
              </>
            ) : null}
          </div>
          {!enabled && usable ? (
            <p data-testid={MAC_LID_TESTID.OFF_HINT} className="text-caption text-fg-muted">
              {t("macLid.wizard.offHint")}
            </p>
          ) : null}
          {error ? (
            <InlineAlert tone="danger" role="alert">
              {t("macLid.error", { error })}
            </InlineAlert>
          ) : null}
        </div>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onSkip}
          data-testid={MAC_LID_TESTID.SKIP}
          className="rounded-xl bg-surface-active px-5 py-2.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("macLid.wizard.skip")}
        </button>
        <button
          type="button"
          onClick={onDone}
          data-testid={MAC_LID_TESTID.DONE}
          className="rounded-xl bg-brand-500 px-5 py-2.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-600"
        >
          {t(pending ? "macLid.wizard.later" : "macPermissions.done")}
        </button>
      </AppModalFooter>
    </div>
  );
}
