import { forwardRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  FolderTree,
  Hash,
  MessageSquare,
  X,
} from "../../shared/ui/icons";
import { getModKeyLabel } from "../../i18n/modKey";
import { DISPLAY_NAME } from "../../platform/buildFlavor";
import { USAGE_INTRO_SHORTCUTS, USAGE_INTRO_TESTID } from "./constants";
import { useIntroKey } from "./personalVariant";
import type { UsageIntroStep } from "./types";

// 卡片压在 78% 的黑色遮罩上：用浮层底色，深色下不至于和遮罩融在一起。
const CARD_CLASS =
  "fixed pointer-events-auto rounded-2xl border border-line bg-surface-overlay p-5 shadow-2xl";
const PRIMARY_BUTTON_CLASS =
  "inline-flex items-center gap-1 rounded-lg bg-brand-500 px-4 py-2 text-body font-medium text-on-accent hover:bg-brand-600";
const QUIET_BUTTON_CLASS =
  "inline-flex items-center gap-1 rounded-lg px-3 py-2 text-body text-fg-muted hover:text-fg-secondary";

const WELCOME_POINTS = [
  { icon: MessageSquare, key: "welcome.point.workspace" },
  { icon: Hash, key: "welcome.point.composer" },
  { icon: FolderTree, key: "welcome.point.modules" },
] as const;

export function UsageIntroWelcomeCard({
  stepCount,
  onStart,
  onLater,
  onSkip,
}: {
  stepCount: number;
  onStart: () => void;
  /** 本次关闭，下次启动再弹一次。 */
  onLater: () => void;
  /** 不再自动弹出。 */
  onSkip: () => void;
}) {
  const { t } = useTranslation("usage-intro");
  const introKey = useIntroKey();
  return (
    <div
      data-testid={USAGE_INTRO_TESTID.WELCOME}
      role="dialog"
      aria-modal="true"
      aria-labelledby="usage-intro-welcome-title"
      className={`${CARD_CLASS} left-1/2 top-1/2 w-[26rem] -translate-x-1/2 -translate-y-1/2 p-6`}
    >
      <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-brand-500/10 text-brand-500">
        <Compass size={22} />
      </span>
      <h2 id="usage-intro-welcome-title" className="mb-2 text-subtitle font-semibold text-fg">
        {t("welcome.title", { brand: DISPLAY_NAME })}
      </h2>
      <p className="mb-5 text-body leading-relaxed text-fg-muted">
        {t("welcome.body", { count: stepCount })}
      </p>
      <ul className="mb-6 space-y-3">
        {WELCOME_POINTS.map(({ icon: Icon, key }) => (
          <li key={key} className="flex items-start gap-3 text-body text-fg-secondary">
            <Icon size={16} className="mt-0.5 shrink-0 text-brand-500" />
            <span>{t(introKey(key))}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onSkip}
          data-testid={USAGE_INTRO_TESTID.WELCOME_SKIP}
          className={`${QUIET_BUTTON_CLASS} -ml-3 mr-auto`}
        >
          {t("welcome.skip")}
        </button>
        <button
          type="button"
          onClick={onLater}
          data-testid={USAGE_INTRO_TESTID.WELCOME_LATER}
          className={QUIET_BUTTON_CLASS}
        >
          {t("welcome.later")}
        </button>
        <button
          type="button"
          autoFocus
          onClick={onStart}
          data-testid={USAGE_INTRO_TESTID.WELCOME_START}
          className={PRIMARY_BUTTON_CLASS}
        >
          {t("welcome.start")}
          <ChevronRight size={16} />
        </button>
      </div>
      <p className="mt-4 text-caption text-fg-subtle">{t("welcome.replayHint")}</p>
    </div>
  );
}

function Keycap({ label }: { label: string }) {
  return (
    <kbd className="min-w-[1.5rem] rounded border border-line bg-surface-hover px-1.5 py-0.5 text-center font-mono text-caption text-fg-secondary">
      {label}
    </kbd>
  );
}

function ShortcutList() {
  const { t } = useTranslation("usage-intro");
  const mod = getModKeyLabel();
  const keyLabel = (key: string) =>
    key === "mod" ? mod : key === "click" ? t("shortcuts.click") : key;

  return (
    <dl className="mb-5 space-y-2">
      {USAGE_INTRO_SHORTCUTS.map(({ keys, labelKey }) => (
        <div key={labelKey} className="flex items-center justify-between gap-4">
          <dt className="text-body text-fg-secondary">{t(labelKey)}</dt>
          <dd className="flex shrink-0 items-center gap-1">
            {keys.map((key) => (
              <Keycap key={key} label={keyLabel(key)} />
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface StepCardProps {
  steps: UsageIntroStep[];
  stepIndex: number;
  style: CSSProperties;
  onPrev: () => void;
  onNext: () => void;
  onGoTo: (index: number) => void;
  onSkip: () => void;
  onComplete: () => void;
  /** 页面导览：「跳过」只关这一页，最后一步是「知道了」。 */
  pageTour?: boolean;
}

export const UsageIntroStepCard = forwardRef<HTMLDivElement, StepCardProps>(
  function UsageIntroStepCard(
    { steps, stepIndex, style, onPrev, onNext, onGoTo, onSkip, onComplete, pageTour = false },
    ref,
  ) {
    const { t } = useTranslation("usage-intro");
    const step = steps[stepIndex];
    const isLastStep = stepIndex >= steps.length - 1;
    const skipLabel = pageTour ? t("action.skipPage") : t("action.skip");

    return (
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="usage-intro-title"
        className={`${CARD_CLASS} transition-[top,left] duration-300 ease-out`}
        style={style}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <p className="text-caption text-fg-muted">
            {t("stepOf", { current: stepIndex + 1, total: steps.length })}
          </p>
          <button
            type="button"
            onClick={onSkip}
            className="shrink-0 rounded-md p-1 text-fg-muted hover:bg-surface-hover hover:text-fg-secondary"
            aria-label={skipLabel}
          >
            <X size={16} />
          </button>
        </div>

        <h2 id="usage-intro-title" className="mb-2 text-body font-semibold text-fg">
          {step.title}
        </h2>
        <p className="mb-4 whitespace-pre-line text-body leading-relaxed text-fg-muted">
          {step.body}
        </p>
        {step.id === "shortcuts" && <ShortcutList />}

        <div
          className="mb-4 flex flex-wrap items-center gap-1"
          role="group"
          aria-label={t("progress")}
        >
          {steps.map((s, index) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onGoTo(index)}
              data-testid={USAGE_INTRO_TESTID.DOT}
              aria-label={t("goToStep", { current: index + 1, title: s.title })}
              aria-current={index === stepIndex ? "step" : undefined}
              className={`h-1.5 rounded-full transition-all ${
                index === stepIndex
                  ? "w-5 bg-brand-500"
                  : index < stepIndex
                    ? "w-1.5 bg-brand-500/40 hover:bg-brand-500/70"
                    : "w-1.5 bg-line-strong hover:bg-fg-subtle"
              }`}
            />
          ))}
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onPrev}
            disabled={stepIndex === 0}
            data-testid={USAGE_INTRO_TESTID.PREV}
            className={`${QUIET_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-30`}
          >
            <ChevronLeft size={16} />
            {t("action.prev")}
          </button>
          <button
            type="button"
            onClick={onSkip}
            data-testid={USAGE_INTRO_TESTID.SKIP}
            className={QUIET_BUTTON_CLASS}
          >
            {skipLabel}
          </button>
          {isLastStep ? (
            <button
              type="button"
              onClick={onComplete}
              data-testid={USAGE_INTRO_TESTID.START}
              className={PRIMARY_BUTTON_CLASS}
            >
              {pageTour ? t("action.done") : t("action.startUsing")}
            </button>
          ) : (
            <button
              type="button"
              onClick={onNext}
              data-testid={USAGE_INTRO_TESTID.NEXT}
              className={PRIMARY_BUTTON_CLASS}
            >
              {t("action.next")}
              <ChevronRight size={16} />
            </button>
          )}
        </div>
        <p className="mt-3 text-micro text-fg-subtle">{t("keyboardHint")}</p>
      </div>
    );
  },
);
