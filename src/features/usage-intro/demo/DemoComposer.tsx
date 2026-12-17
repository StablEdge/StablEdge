import {
  ArrowUp,
  AtSign,
  Brain,
  ChevronDown,
  FolderPlus,
  Hash,
  Mic,
  Paperclip,
  Puzzle,
  ShieldCheck,
  Sparkles,
} from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { COMPOSER_INPUT_MIN_HEIGHT_CLASS } from "../../../components/Chat/chatInput/chatInputClasses";
import { CHAT_HEADER_CHIP } from "../../../components/Chat/dropdownStyles";
import { CHAT_MODE_ICONS } from "../../../components/Chat/chatModeIcons";
import { CHAT_MODE_LABEL_KEY } from "../../../components/Chat/chatModeLabels";
import { USAGE_INTRO_TARGET_COMPOSER } from "../constants";
import { useIntroKey } from "../personalVariant";

const DEMO_MIDDLE_KEY = "demo.composer.middle";

const PILL_CLASS = "flex h-7 items-center gap-1 rounded-lg px-2 text-caption text-fg-secondary";
const HEADER_CHIP_CLASS = `${CHAT_HEADER_CHIP} text-fg-muted`;
const DEMO_MODE = "agent" as const;

function DemoChip({ icon: Icon, label }: { icon: typeof Hash; label: string }) {
  return (
    <span className="mx-1 inline-flex items-center gap-0.5 rounded-md bg-brand-500/10 px-1.5 py-0.5 align-baseline text-body font-medium text-brand-600 dark:text-brand-300">
      <Icon size={12} />
      {label}
    </span>
  );
}

/** 用量环：只画静态弧线，对应真实输入框右上角的上下文用量。 */
function DemoUsageRing() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden className="text-fg-subtle">
      <circle cx={8} cy={8} r={6} fill="none" stroke="currentColor" strokeWidth={2} opacity={0.3} />
      <circle
        cx={8}
        cy={8}
        r={6}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeDasharray="12 38"
        transform="rotate(-90 8 8)"
        className="text-brand-500"
      />
    </svg>
  );
}

/**
 * 输入框上沿：视觉对齐 `ChatInputHeaderBar`（安全确认、对话模式、所属项目、能力，右侧用量环）。
 * 对话模式就在这里切换，导览「输入框」一步讲的就是这一排。
 */
function DemoHeaderBar() {
  const { t } = useTranslation("chat");
  const ModeIcon = CHAT_MODE_ICONS[DEMO_MODE];
  return (
    <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
      <div className="flex min-w-0 items-center gap-1">
        <span className={HEADER_CHIP_CLASS}>
          <ShieldCheck size={12} className="shrink-0" />
          <ChevronDown size={12} className="shrink-0" />
        </span>
        <span className={HEADER_CHIP_CLASS}>
          <ModeIcon size={12} className="shrink-0" />
          <span className="whitespace-nowrap">{t(CHAT_MODE_LABEL_KEY[DEMO_MODE])}</span>
          <ChevronDown size={12} className="shrink-0" />
        </span>
        <span className={HEADER_CHIP_CLASS}>
          <FolderPlus size={12} className="shrink-0" />
          <span className="truncate">{t("project.none")}</span>
        </span>
        <span className={HEADER_CHIP_CLASS}>
          <Puzzle size={12} className="shrink-0" />
          <span className="whitespace-nowrap">{t("picker.capability.label")}</span>
          <ChevronDown size={12} className="shrink-0" />
        </span>
      </div>
      <DemoUsageRing />
    </div>
  );
}

/** 导览 Demo 输入框：视觉对齐 `ChatInputHeaderBar` + 输入框 + `ChatInputActionBar`。 */
export function DemoComposer() {
  const { t } = useTranslation("usage-intro");
  const middleKey = useIntroKey()(DEMO_MIDDLE_KEY);
  // 个人身份和 Me 没有同事：示例句换成不 @ 人的写法。
  const withColleague = middleKey === DEMO_MIDDLE_KEY;

  return (
    <div className="shrink-0 p-6 pt-2">
      <div data-usage-intro-target={USAGE_INTRO_TARGET_COMPOSER} className="mx-auto max-w-3xl">
        <DemoHeaderBar />
        <div className="rounded-lg border border-line bg-surface-elevated p-3 shadow-sm">
          <p className={`${COMPOSER_INPUT_MIN_HEIGHT_CLASS} text-subtitle leading-relaxed text-fg`}>
            {t("demo.composer.prefix")}
            <DemoChip icon={Hash} label={t("demo.composer.skill")} />
            {t(middleKey)}
            {withColleague && (
              <>
                <DemoChip icon={AtSign} label={t("demo.composer.colleague")} />
                {t("demo.composer.suffix")}
              </>
            )}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 pt-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted">
                <Paperclip size={16} />
              </div>
              <div className={PILL_CLASS}>
                <Sparkles size={14} />
                <span>{t("demo.composer.model")}</span>
                <ChevronDown size={12} className="text-fg-muted" />
              </div>
              <div className={`${PILL_CLASS} text-fg-muted`}>
                <Brain size={14} />
                <span>{t("demo.thinking")}</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted">
                <Mic size={16} />
              </div>
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-500 text-on-accent">
                <ArrowUp size={14} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
