/**
 * 一键安装（S02 / S03）：先给安装计划（`cli_catalog_plan`），点「安装」就是用户确认，带作用域令牌调
 * `cli_catalog_install`，一直等到返回。宿主没有安装进度事件：进度只是不定进度示意，已用时间前端自己数。
 * 关掉弹窗不取消安装，装好后页面经 `cli_catalog_changed` 自己更新。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "../../../../shared/ui/icons";
import type { CliCatalogPlanView, CliCatalogView } from "../../../../generated/commands";
import { CommandError } from "../../../../platform/invoke";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { cliCatalogApi } from "../../../abilities/cli/catalog/catalogApi";
import { cliErrorText } from "../../../abilities/cli/cliApi";
import { LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED } from "../../../abilities/cli/constantsErrors";
import {
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";
import { clockText, EXT_I18N } from "./extSourcesModel";

type Phase =
  | { kind: "plan" }
  | { kind: "running"; startedAt: number }
  | { kind: "failed"; code: string; reason: string }
  | { kind: "unsupported" };

const TICK_MS = 1000;
const LABEL_CLASS = "text-caption text-fg-muted";
const VALUE_CLASS = "min-w-0 break-all text-caption text-fg-secondary";

function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, (now - startedAt) / 1000);
}

function PlanRows({ plan }: { plan: CliCatalogPlanView }) {
  const { t } = useTranslation("settings");
  const rows: Array<[string, string]> = [
    [t(`${EXT_I18N}.install.command`), [plan.command, ...plan.args].join(" ")],
    [t(`${EXT_I18N}.install.source`), plan.source],
    [t(`${EXT_I18N}.install.version`), `${plan.version} ${t(`${EXT_I18N}.install.pinned`)}`],
  ];
  if (plan.installEnvNames.length > 0) {
    rows.push([
      t(`${EXT_I18N}.install.env`),
      `${plan.installEnvNames.join(", ")} ${t(`${EXT_I18N}.install.envHint`)}`,
    ]);
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-surface-subtle p-3">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className={LABEL_CLASS}>{label}</dt>
          <dd className={`${VALUE_CLASS} font-mono`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ExtInstallDialog({
  view,
  name,
  installedVersion,
  onClose,
  onInstallingChange,
}: {
  view: CliCatalogView;
  /** 已翻译的工具名。 */
  name: string;
  /** 本机登记的版本（版本超范围时显示）。 */
  installedVersion: string | null;
  onClose: () => void;
  onInstallingChange: (installing: boolean) => void;
}) {
  const { t } = useTranslation("settings");
  const { t: tSkills } = useTranslation("skills");
  const [plan, setPlan] = useState<CliCatalogPlanView | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "plan" });
  const elapsed = useElapsed(phase.kind === "running" ? phase.startedAt : null);

  useEffect(() => {
    let alive = true;
    cliCatalogApi.plan(view.id).then(
      (next) => alive && setPlan(next),
      (error: unknown) => alive && setPlanError(cliErrorText(error, tSkills)),
    );
    return () => {
      alive = false;
    };
  }, [view.id, tSkills]);

  const install = async () => {
    setPhase({ kind: "running", startedAt: Date.now() });
    onInstallingChange(true);
    try {
      await cliCatalogApi.install(view.id);
      onClose();
    } catch (error: unknown) {
      const code = CommandError.is(error) ? error.code : "";
      if (code === LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED) setPhase({ kind: "unsupported" });
      else setPhase({ kind: "failed", code, reason: cliErrorText(error, tSkills) });
    } finally {
      onInstallingChange(false);
    }
  };

  const running = phase.kind === "running";
  const spec = `${view.package ?? view.id}@${plan?.version ?? view.version ?? ""}`;

  return (
    <AppModal variant="compact" onClose={onClose}>
      <AppModalHeader
        title={t(`${EXT_I18N}.install.title`, { name })}
        closeLabel={t(`${EXT_I18N}.install.cancel`)}
        icon={<Download size={18} />}
      />
      <AppModalBody className="space-y-3">
        {plan ? <PlanRows plan={plan} /> : null}
        {!plan && !planError ? <RingSpinner size={16} /> : null}
        {planError ? <InlineAlert tone="danger">{planError}</InlineAlert> : null}
        {plan?.risk.map((risk) => (
          <InlineAlert key={risk} tone="warning">
            {t(`${EXT_I18N}.install.risk.${risk}`, { defaultValue: risk })}
          </InlineAlert>
        ))}
        {phase.kind === "plan" ? (
          <p className="text-caption text-fg-muted">{t(`${EXT_I18N}.install.after`)}</p>
        ) : null}
        {running ? (
          <div className="space-y-1" role="status">
            <div className="flex items-center gap-2 text-caption text-fg-secondary">
              <RingSpinner size={14} />
              {t(`${EXT_I18N}.install.running`, { spec, elapsed: clockText(elapsed) })}
            </div>
            <p className="text-caption text-fg-subtle">{t(`${EXT_I18N}.install.runningHint`)}</p>
          </div>
        ) : null}
        {phase.kind === "failed" ? (
          <InlineAlert tone="danger" role="alert">
            <div className="font-medium">{t(`${EXT_I18N}.install.failedTitle`)}</div>
            {t(`${EXT_I18N}.install.failed`, { reason: phase.reason, code: phase.code })}
          </InlineAlert>
        ) : null}
        {phase.kind === "unsupported" ? (
          <InlineAlert tone="warning" role="alert">
            <div className="font-medium">{t(`${EXT_I18N}.install.unsupportedTitle`)}</div>
            {t(`${EXT_I18N}.install.unsupported`, {
              version: installedVersion ?? "?",
              range: view.supported ?? "",
            })}
          </InlineAlert>
        ) : null}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" className={SETTINGS_GHOST_BUTTON_CLASS} onClick={onClose}>
          {t(`${EXT_I18N}.install.cancel`)}
        </button>
        {phase.kind === "unsupported" ? null : (
          <button
            type="button"
            className={SETTINGS_PRIMARY_BUTTON_CLASS}
            disabled={!plan || running}
            onClick={() => void install()}
          >
            {running ? <RingSpinner size={14} /> : null}
            {running
              ? t(`${EXT_I18N}.install.busy`)
              : phase.kind === "failed"
                ? t(`${EXT_I18N}.install.retry`)
                : t(`${EXT_I18N}.install.confirm`)}
          </button>
        )}
      </AppModalFooter>
    </AppModal>
  );
}
