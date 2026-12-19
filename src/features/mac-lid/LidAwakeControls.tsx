import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  LID_AWAKE_MAX_THRESHOLD,
  LID_AWAKE_MIN_CUSTOM_THRESHOLD,
  type LidAwakeStatus,
} from "../../platform/lidAwake";
import { SegmentedChoice, type SegmentedOption } from "../../shared/ui/SegmentedChoice";
import { isPresetThreshold, lidStatusLine, LID_THRESHOLD_PRESETS } from "./lidStatusText";

/** 状态只用前面的小圆点区分语气，字一律中性色（12-17 用户定稿，不再用彩色字和提示条）。 */
const DOT_CLASS = {
  active: "bg-brand-500",
  muted: "bg-fg-subtle",
  warning: "bg-warning",
} as const;

/** 开关下面那行状态：小圆点 + 一行字。去系统设置允许的入口在「还差一步」那一行。 */
export function LidStatusText({ status }: { status: LidAwakeStatus }) {
  const { t } = useTranslation("settings");
  const line = lidStatusLine(status);
  return (
    <span
      data-testid="mac-lid-status"
      data-state={status.state}
      data-tone={line.tone}
      className={`inline-flex items-center gap-1.5 ${
        line.tone === "active" ? "text-fg-secondary" : "text-fg-muted"
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[line.tone]}`}
      />
      {t(line.key, line.values)}
    </span>
  );
}

type ThresholdChoice = `${(typeof LID_THRESHOLD_PRESETS)[number]}` | "custom";

function clampCustom(value: number): number {
  return Math.min(LID_AWAKE_MAX_THRESHOLD, Math.max(LID_AWAKE_MIN_CUSTOM_THRESHOLD, value));
}

/** 电量阈值：不限 / 10% / 20% / 30% / 自定义（5–95）。 */
export function BatteryThresholdChoice({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("settings");
  const preset = isPresetThreshold(value);
  const [customOpen, setCustomOpen] = useState(!preset);
  const [draft, setDraft] = useState(preset ? "15" : String(value));

  useEffect(() => {
    if (!isPresetThreshold(value)) {
      setCustomOpen(true);
      setDraft(String(value));
    }
  }, [value]);

  const options: SegmentedOption<ThresholdChoice>[] = [
    ...LID_THRESHOLD_PRESETS.map((n) => ({
      value: `${n}` as ThresholdChoice,
      label: n === 0 ? t("macLid.threshold.none") : `${n}%`,
      disabled,
    })),
    { value: "custom", label: t("macLid.threshold.custom"), disabled },
  ];
  const selected: ThresholdChoice = customOpen ? "custom" : (`${value}` as ThresholdChoice);

  const commitDraft = () => {
    const parsed = Number.parseInt(draft, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = clampCustom(parsed);
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <SegmentedChoice
        value={selected}
        options={options}
        ariaLabel={t("macLid.threshold.title")}
        onChange={(choice) => {
          if (choice === "custom") {
            setCustomOpen(true);
            const next = clampCustom(Number.parseInt(draft, 10) || 15);
            setDraft(String(next));
            if (next !== value) onChange(next);
            return;
          }
          setCustomOpen(false);
          onChange(Number(choice));
        }}
      />
      {customOpen ? (
        <label className="flex items-center gap-1 text-caption text-fg-secondary">
          <input
            type="number"
            inputMode="numeric"
            min={LID_AWAKE_MIN_CUSTOM_THRESHOLD}
            max={LID_AWAKE_MAX_THRESHOLD}
            value={draft}
            disabled={disabled}
            aria-label={t("macLid.threshold.customAria")}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitDraft();
            }}
            className="w-14 rounded-md border border-line bg-transparent px-2 py-1 text-right text-caption text-fg outline-none focus:border-brand-500"
          />
          %
        </label>
      ) : null}
    </div>
  );
}
