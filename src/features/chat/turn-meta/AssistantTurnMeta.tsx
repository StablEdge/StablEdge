import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { formatDateTime, getLocale } from "../../../i18n";
import { ModelIcon } from "../../../components/Chat/modelSelectorBranding";
import type { ModelBrand } from "../../../stores/modelCatalog";
import {
  TURN_META_CLOCK_ONLY_CLASS,
  TURN_META_CLOCK_OPTIONS,
  TURN_META_CLOCK_STAMP_CLASS,
  TURN_META_CONTAINER_CLASS,
  TURN_META_DURATION_CLASS,
  TURN_META_FULL_STAMP_CLASS,
} from "./constants";

const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;

type Translate = (key: string, options?: Record<string, unknown>) => string;

function formatTurnDuration(t: Translate, startedAt: number, endedAt: number): string {
  const sec = Math.max(0, Math.round((endedAt - startedAt) / MS_PER_SECOND));
  if (sec >= SECONDS_PER_MINUTE) {
    return t("message.durationMinutesSeconds", {
      minutes: Math.floor(sec / SECONDS_PER_MINUTE),
      seconds: sec % SECONDS_PER_MINUTE,
    });
  }
  return t("message.durationSeconds", { count: sec });
}

export interface AssistantTurnMetaModel {
  key: string;
  name: string;
  dedicated: boolean;
  /** 目录品牌（决定图标）；模型已不在目录里时为空。 */
  brand?: ModelBrand;
}

export interface AssistantTurnMetaProps {
  createdAt: number;
  endedAt: number;
  model: AssistantTurnMetaModel | null;
  /** 行尾的悬停操作（复制、引用、分叉、分享），由调用方组装。 */
  actions?: ReactNode;
}

/**
 * 助手回复底部的元信息行（U-08）：时间和耗时不折行；栏窄时先收日期、再收时刻，
 * 耗时始终保留；模型名截断让位，悬停看全名。收起顺序见 `./constants`。
 */
export function AssistantTurnMeta({ createdAt, endedAt, model, actions }: AssistantTurnMetaProps) {
  const { t } = useTranslation("chat");
  const locale = getLocale();
  const hasDuration = endedAt > createdAt;
  const stampAt = hasDuration ? endedAt : createdAt;
  const fullStamp = formatDateTime(stampAt, locale);
  const clockStamp = formatDateTime(stampAt, locale, TURN_META_CLOCK_OPTIONS);
  const duration = hasDuration ? formatTurnDuration(t, createdAt, endedAt) : null;
  return (
    <div className={TURN_META_CONTAINER_CLASS}>
      <div className="flex items-center gap-2 text-caption text-fg-subtle select-none">
        <span
          className="shrink-0 whitespace-nowrap"
          title={duration ? `${fullStamp} ${duration}` : fullStamp}
        >
          <span className={TURN_META_FULL_STAMP_CLASS}>{fullStamp}</span>
          <span className={duration ? TURN_META_CLOCK_STAMP_CLASS : TURN_META_CLOCK_ONLY_CLASS}>
            {clockStamp}
          </span>
          {duration ? <span className={TURN_META_DURATION_CLASS}>{duration}</span> : null}
        </span>
        {model ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            <ModelIcon brand={model.brand} size={12} dedicated={model.dedicated} />
            <span className="max-w-[12rem] truncate" title={model.name}>
              {model.name}
            </span>
          </span>
        ) : null}
        {actions}
      </div>
    </div>
  );
}
