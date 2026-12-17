import { useTranslation } from "react-i18next";
import {
  STATUS_DOT_BASE_CLASS,
  STATUS_DOT_TONE_CLASS,
  STATUS_TEXT_TONE_CLASS,
} from "../../../shared/ui/statusDot";
import {
  LINK_DOT_STATUS_TONE,
  LINK_DOT_TONE_LABEL_KEY as TONE_LABEL_KEY,
  type LinkDotTone,
} from "./constants";
import { summarizeDots } from "./linkStatus";

export interface LinkStatusDotsProps {
  tones: readonly LinkDotTone[];
  className?: string;
}

/** 从对话状态点：报错排最前，超出上限显示 +N；胶囊与左栏共用。 */
export function LinkStatusDots({ tones, className }: LinkStatusDotsProps) {
  const { t } = useTranslation("chat");
  if (tones.length === 0) return null;
  const summary = summarizeDots(tones);
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 ${className ?? ""}`}
      data-testid="link-status-dots"
    >
      {summary.tones.map((tone, index) => (
        <LinkStatusDot key={`${tone}-${index}`} tone={tone} />
      ))}
      {summary.overflow > 0 ? (
        <span className="text-caption text-fg-subtle tabular-nums">
          {t("masterSlave.capsule.moreDots", { count: summary.overflow })}
        </span>
      ) : null}
    </span>
  );
}

/** 单个状态点（左栏从对话行尾）：与 StatusTag 同一份圆点样式与状态色。 */
export function LinkStatusDot({ tone }: { tone: LinkDotTone }) {
  const { t } = useTranslation("chat");
  const status = LINK_DOT_STATUS_TONE[tone];
  return (
    <span
      data-tone={tone}
      data-status-tone={status}
      className={`inline-block ${STATUS_DOT_BASE_CLASS} ${STATUS_DOT_TONE_CLASS[status]} ${STATUS_TEXT_TONE_CLASS[status]}`}
      title={t(TONE_LABEL_KEY[tone])}
      aria-label={t(TONE_LABEL_KEY[tone])}
    />
  );
}
