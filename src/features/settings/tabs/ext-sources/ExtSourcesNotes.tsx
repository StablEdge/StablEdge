/**
 * 外部任务来源页的页头说明和脚注。
 *
 * 页头边界说明讲清本页和「派任务进来」的分工；跳到「派任务进来」的链接只在目标页当前可见时渲染，
 * 判定直接查导航树（`visibleSettingsPages(isTeamOnlyHidden())`），不写死版本（Q6-A）。
 * 12-01：页脚那句「白名单在派任务进来里设置」和页头边界说明重复，删了，「去设置」只留页头一处；
 * 页头说明缩成一行，原文进「了解更多」。
 */
import { useTranslation } from "react-i18next";
import { emitUiEvent } from "../../../../platform/emit";
import { EVENT } from "../../../../platform/events";
import { logger } from "../../../../platform/log";
import { isTeamOnlyHidden } from "../../edition";
import { visibleSettingsPages } from "../../navigation";
import { SETTINGS_FOOTNOTE_CLASS, SETTINGS_LINK_BUTTON_CLASS } from "../../ui/settingsStyles";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { EXT_I18N, EXT_TEST_ID, INTAKE_RULES_TAB } from "./extSourcesModel";

function openIntakeRules(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: INTAKE_RULES_TAB }).catch((error: unknown) =>
    logger.warn("[ext-sources] open intake settings failed", error),
  );
}

function RulesLink({ testId, label }: { testId: string; label: string }) {
  const visible = visibleSettingsPages(isTeamOnlyHidden()).some(
    (page) => page.id === INTAKE_RULES_TAB,
  );
  if (!visible) return null;
  return (
    <button
      type="button"
      className={SETTINGS_LINK_BUTTON_CLASS}
      onClick={openIntakeRules}
      data-testid={testId}
    >
      {label}
    </button>
  );
}

export function ExtSourcesHeader() {
  const { t } = useTranslation("settings");
  return (
    <div className="space-y-1.5">
      <p className="text-caption text-fg-muted">
        {t(`${EXT_I18N}.desc`)}
        <SettingsLearnMore title={t(`${EXT_I18N}.title`)}>
          {t(`${EXT_I18N}.descDetail`)}
        </SettingsLearnMore>
      </p>
      <p className="text-caption text-fg-subtle">
        {t(`${EXT_I18N}.page.boundary`)}{" "}
        <RulesLink testId={EXT_TEST_ID.boundaryLink} label={t(`${EXT_I18N}.footnote.openRules`)} />
      </p>
    </div>
  );
}

export function ExtSourcesFootnote() {
  const { t } = useTranslation("settings");
  return <p className={SETTINGS_FOOTNOTE_CLASS}>{t(`${EXT_I18N}.footnote.audit`)}</p>;
}
