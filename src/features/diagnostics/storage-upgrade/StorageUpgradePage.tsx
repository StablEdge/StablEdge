import { Check, Loader2 } from "../../../shared/ui/icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StorageUpgradeProgress } from "../../../api/diagnostics";
import { AssistantOrbVisual } from "../../../components/Layout/AssistantOrbButton";
import { initI18n } from "../../../i18n";
import { resolveSystemLocale } from "../../../i18n/detectLocale";
import { formatBytes } from "../../../shared/format/bytes";
import { overallPercent } from "./stepPercent";
import "./storageUpgrade.css";

/** 球出现后多久收成进度线；与安装器 `ISLE_OPEN_DELAY_MS` 一致。 */
const ISLE_OPEN_DELAY_MS = 450;

/** 步骤清单只列这三步；清理遗留日志在它们之前，只显示在进度线上。 */
const STEPS = ["backup", "convert", "starting"] as const;

type StepState = "pending" | "running" | "done";

function stepState(index: number, current: number): StepState {
  if (index < current) return "done";
  return index === current ? "running" : "pending";
}

const STEP_TEXT: Record<StepState, string> = {
  pending: "text-fg-subtle",
  running: "text-fg",
  done: "text-fg-muted",
};

function StepMark({ state }: { state: StepState }) {
  if (state === "done") return <Check size={12} strokeWidth={1.5} aria-hidden="true" />;
  if (state === "running") {
    return (
      <Loader2
        size={12}
        strokeWidth={1.5}
        aria-hidden="true"
        className="animate-spin text-brand-500 reduce-motion:animate-none"
      />
    );
  }
  return <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-fg-subtle opacity-60" />;
}

/**
 * 数据升级进度页，与安装器的安装屏同款：品牌球收成进度线，下面是标题和步骤清单。
 * 此时用户偏好还读不到（依赖 AppState），界面语言按系统语言初始化。
 */
export function StorageUpgradePage({ progress }: { progress: StorageUpgradeProgress }) {
  const { t } = useTranslation("diagnostics");
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void resolveSystemLocale()
      .then((locale) => initI18n(locale))
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setOpen(true), ISLE_OPEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  if (!ready) return <main className="min-h-screen bg-app" />;

  const percent = overallPercent(progress);
  const cleanup = progress.legacyLogCleanup;
  const current = STEPS.findIndex((step) => step === progress.phase);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-app px-8">
      <div className="w-full max-w-md text-center">
        <div className="sd-upgrade-isle" data-open={open ? "true" : undefined}>
          <div className="sd-siri-orb" aria-hidden="true">
            <AssistantOrbVisual />
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="sd-upgrade-isle__bar"
          >
            <span className="sd-upgrade-isle__clip">
              <span className="sd-upgrade-isle__fill" style={{ width: `${percent}%` }} />
            </span>
            <span
              data-phase={progress.phase}
              className="sd-upgrade-isle__label sd-upgrade-isle__label--start text-caption text-fg-secondary"
            >
              {t(`upgrade.phase.${progress.phase}`)}
            </span>
            <span className="sd-upgrade-isle__label sd-upgrade-isle__label--end text-caption tabular-nums text-fg-muted">
              {percent}%
            </span>
          </div>
        </div>

        <h1 className="mt-2 text-title font-medium text-fg">{t("upgrade.title")}</h1>
        <p className="mt-1.5 text-body text-fg-muted">{t("upgrade.keepOpen")}</p>

        <ol className="mt-6 rounded-lg border border-line-hairline bg-surface py-1.5 text-left">
          {STEPS.map((step, index) => {
            const state = stepState(index, current);
            return (
              <li
                key={step}
                data-step={step}
                data-state={state}
                className={`flex h-9 items-center gap-2.5 px-4 text-body ${STEP_TEXT[state]}`}
              >
                <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                  <StepMark state={state} />
                </span>
                <span>{t(`upgrade.phase.${step}`)}</span>
              </li>
            );
          })}
        </ol>

        {cleanup?.outcome === "removed" && (
          <p data-testid="legacy-log-freed" className="mt-2 text-left text-caption text-fg-muted">
            {t("upgrade.legacyLogFreed", { size: formatBytes(cleanup.freedBytes) })}
          </p>
        )}
      </div>
    </main>
  );
}
