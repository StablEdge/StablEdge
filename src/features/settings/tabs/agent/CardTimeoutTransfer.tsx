import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CARD_TIMEOUT_CATEGORIES,
  type CardTimeoutCategory,
} from "../../../../entities/chat/cardTimeouts";
import { CARD_TIMEOUT_META } from "../../../../components/Chat/chatCards/cardTimeoutMeta";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { Switch } from "../../../../shared/ui/Switch";
import { SettingsActionButton, SettingsControlRow } from "../../ui/SettingsRows";
import {
  SETTINGS_FIELD_CONTROL_CLASS,
  SETTINGS_LIST_CLASS,
  SETTINGS_NUMBER_INPUT_WIDTH,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../../ui/settingsStyles";
import { useNumberDraft } from "../../ui/useNumberDraft";

/**
 * 确认卡等待时长（V9，12-01 合并）：一行里是秒数输入框和「按类别…」，点开是居中弹窗，
 * 每类卡片一行，右侧开关打开 = 一直等你处理，关掉 = 按这一行的秒数自动取消。
 *
 * 原先「安全确认等待时间（秒）」和「卡片等待时限」是上下两行，设的是同一件事。存储本来就只有
 * 一个时长（`approval_timeout_seconds`）加「一直等」的类别列表（`untimed`），所以合并只动界面，
 * 不迁移配置。没有逐类秒数——设计稿的「每类填分钟数」需要宿主支持逐类时长，留待后续。
 * 开关即时生效，与卡片底部的「不自动过期」开关同步。
 */
export function CardTimeoutTransfer({
  untimed,
  timeoutSeconds,
  min,
  max,
  disabled,
  onChange,
  onTimeoutCommit,
}: {
  untimed: readonly CardTimeoutCategory[];
  timeoutSeconds: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (next: CardTimeoutCategory[]) => void;
  onTimeoutCommit: (seconds: number) => void;
}) {
  const { t } = useTranslation("settings");
  const { t: tChat } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const untimedSet = new Set(untimed);
  const { draft, change, commit } = useNumberDraft({
    value: timeoutSeconds,
    min,
    max,
    onCommit: onTimeoutCommit,
  });
  const hint =
    untimedSet.size > 0
      ? t("agent.cardTimeout.hintSome", { min, max, count: untimedSet.size })
      : t("agent.cardTimeout.hintNone", { min, max });

  const toggle = (category: CardTimeoutCategory, waitForever: boolean) => {
    if (disabled) return;
    const next = new Set(untimed);
    if (waitForever) next.add(category);
    else next.delete(category);
    onChange(CARD_TIMEOUT_CATEGORIES.filter((c) => next.has(c)));
  };

  return (
    <>
      <SettingsControlRow
        title={t("agent.cardTimeout.title")}
        hint={<span data-testid="card-timeout-summary">{hint}</span>}
      >
        <div className="flex items-center justify-end gap-2">
          <div className={`${SETTINGS_NUMBER_INPUT_WIDTH} shrink-0`}>
            <input
              type="number"
              inputMode="numeric"
              aria-label={t("agent.safety.timeout.title")}
              min={min}
              max={max}
              value={draft}
              disabled={disabled}
              onChange={(e) => change(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className={SETTINGS_FIELD_CONTROL_CLASS}
            />
          </div>
          <span className="shrink-0 text-caption text-fg-muted">{t("agent.cardTimeout.unit")}</span>
          <SettingsActionButton inline disabled={disabled} onClick={() => setOpen(true)}>
            {t("agent.cardTimeout.configure")}
          </SettingsActionButton>
        </div>
      </SettingsControlRow>
      {open && (
        <AppModal variant="compact" onClose={() => setOpen(false)}>
          <AppModalHeader
            title={t("agent.cardTimeout.title")}
            description={t("agent.cardTimeout.modalDesc", { seconds: timeoutSeconds })}
            closeLabel={t("page.close")}
          />
          <AppModalBody>
            <div className={SETTINGS_LIST_CLASS} data-testid="card-timeout-list">
              {CARD_TIMEOUT_CATEGORIES.map((category) => {
                const { icon: Icon, labelKey } = CARD_TIMEOUT_META[category];
                const label = tChat(labelKey);
                const waitForever = untimedSet.has(category);
                return (
                  <div
                    key={category}
                    className="flex items-center gap-3 px-4 py-2.5"
                    data-testid={`card-timeout-row-${category}`}
                  >
                    <Icon size={15} className="shrink-0 text-fg-muted" />
                    <span className="min-w-0 flex-1 truncate text-body text-fg">{label}</span>
                    <span className="shrink-0 text-caption text-fg-subtle tabular-nums">
                      {waitForever
                        ? t("agent.cardTimeout.waitForever")
                        : t("agent.cardTimeout.seconds", { seconds: timeoutSeconds })}
                    </span>
                    <Switch
                      checked={waitForever}
                      disabled={disabled}
                      ariaLabel={t("agent.cardTimeout.toggleLabel", { name: label })}
                      onChange={(next) => toggle(category, next)}
                    />
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-caption text-fg-subtle">{t("agent.cardTimeout.hint")}</p>
          </AppModalBody>
          <AppModalFooter>
            <button
              type="button"
              className={SETTINGS_PRIMARY_BUTTON_CLASS}
              onClick={() => setOpen(false)}
            >
              {t("agent.cardTimeout.done")}
            </button>
          </AppModalFooter>
        </AppModal>
      )}
    </>
  );
}
