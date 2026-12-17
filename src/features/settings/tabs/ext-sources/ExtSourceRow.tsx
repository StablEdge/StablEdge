/**
 * 工具卡下面的来源子行（Q1-A）：来源名 · 类型、状态标签、上次同步，右边立即刷新和开关。
 * 开关调 `issue_ext_source_set_enabled`；工具没装好 / 没登录时开关灰掉并给原因。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "../../../../shared/ui/icons";
import type { ExtSourceStatus } from "../../../../generated/commands";
import { extKindKey } from "../../../../entities/issues/extSource";
import { getLocale } from "../../../../i18n";
import { logger } from "../../../../platform/log";
import { Switch } from "../../../../shared/ui/Switch";
import { ToneTag } from "../../../../shared/ui/ToneTag";
import { sourceI18nId } from "../../../issues/platformSource";
import {
  EXT_I18N,
  EXT_TEST_ID,
  relativeTime,
  sourceTagOf,
  sourceTagTone,
  type ToolState,
} from "./extSourcesModel";

const SOURCE_NAME_PREFIX = "issues.intake.source.";
const ICON_BUTTON_CLASS =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-chat-control text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary disabled:cursor-not-allowed disabled:opacity-40";

/** 来源副行：没就绪的原因、关闭说明、暂停后的上次成功、出错原因或上次同步。 */
function useSourceLine(source: ExtSourceStatus, toolState: ToolState, blockedKey: string | null) {
  const { t } = useTranslation("settings");
  const { t: tPages } = useTranslation("pages");
  const locale = getLocale();
  if (blockedKey) return t(`${EXT_I18N}.source.${blockedKey}`);
  if (!source.enabled) return t(`${EXT_I18N}.source.offHint`);
  const at = source.lastPullAt;
  if (source.pausedAuth || toolState === "unsupported_version") {
    return at ? t(`${EXT_I18N}.source.lastOk`, { at: new Date(at).toLocaleString(locale) }) : "";
  }
  if (source.lastErrorCode) {
    return t(`${EXT_I18N}.source.lastError`, {
      ago: at ? relativeTime(at, locale) : "—",
      reason: tPages(`issues.sync.error.${source.lastErrorCode}`, {
        defaultValue: source.lastErrorCode,
      }),
      next: source.nextPullAt ? relativeTime(source.nextPullAt, locale) : "—",
    });
  }
  if (!at) return "";
  return t(`${EXT_I18N}.source.lastSync`, {
    ago: relativeTime(at, locale),
    count: source.lastCount ?? 0,
  });
}

export function ExtSourceRow({
  source,
  toolState,
  blockedKey,
  onToggle,
  onRefresh,
}: {
  source: ExtSourceStatus;
  toolState: ToolState;
  /** 工具没就绪时的提示键尾段；有值时开关不可用。 */
  blockedKey: string | null;
  onToggle: (source: string, enabled: boolean) => Promise<void>;
  onRefresh: (source: string) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const { t: tPages } = useTranslation("pages");
  const [busy, setBusy] = useState(false);
  const name = tPages(`${SOURCE_NAME_PREFIX}${sourceI18nId(source.source)}`);
  const tag = blockedKey ? null : sourceTagOf(source, toolState);
  const line = useSourceLine(source, toolState, blockedKey);
  const locked = blockedKey !== null || toolState === "unsupported_version";

  const run = (task: () => Promise<void>, what: string) => {
    setBusy(true);
    task()
      .catch((error: unknown) => logger.warn(`[ext-sources] ${what} failed`, error))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className="flex items-center justify-between gap-4 py-3 pl-14 pr-4"
      data-testid={EXT_TEST_ID.source}
      data-source={source.source}
    >
      <div className={`min-w-0 flex-1 ${blockedKey ? "opacity-70" : ""}`}>
        <div className="flex flex-wrap items-center gap-2 text-body text-fg">
          <span>{name}</span>
          <span className="text-caption text-fg-muted">
            {t(`${EXT_I18N}.kind.${extKindKey(source.kind)}`)}
          </span>
          {tag ? (
            <ToneTag tone={sourceTagTone(tag)}>{t(`${EXT_I18N}.source.${tag}`)}</ToneTag>
          ) : null}
        </div>
        {line ? <p className="mt-0.5 text-caption text-fg-muted">{line}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!locked && source.enabled ? (
          <button
            type="button"
            className={ICON_BUTTON_CLASS}
            disabled={busy}
            aria-label={t(`${EXT_I18N}.source.refresh`)}
            title={t(`${EXT_I18N}.source.refresh`)}
            onClick={() => run(() => onRefresh(source.source), "refresh")}
          >
            <RefreshCw size={14} />
          </button>
        ) : null}
        <Switch
          checked={source.enabled && !blockedKey}
          disabled={locked || busy}
          ariaLabel={name}
          onChange={(next) => run(() => onToggle(source.source, next), "toggle")}
        />
      </div>
    </div>
  );
}
