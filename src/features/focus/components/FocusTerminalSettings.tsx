import { useTranslation } from "react-i18next";
import { hostTextKey } from "../../../platform/linuxTextKeys";
import type { FocusTerminalRules } from "../focusTerminals";
import { FocusChipEditor } from "./FocusChipEditor";
import { Row, SETTINGS_CARD, Switch } from "./FocusSettingControls";

/**
 * 选了终端或日志文件、还没开始专注时，专注栏下方的「报错触发」设置。专注中不能改。
 * 退出码与允许执行只对终端有效：只选了文件时不显示，两者都选时标「仅终端」。
 */
export function FocusTerminalSettings({
  rules,
  hasTerminals,
  hasFiles,
  onChange,
}: {
  rules: FocusTerminalRules;
  hasTerminals: boolean;
  hasFiles: boolean;
  onChange: (rules: FocusTerminalRules) => void;
}) {
  const { t } = useTranslation("chat");
  const onlyTerminal = hasFiles && (
    <span className="rounded bg-surface-hover px-1 text-micro text-fg-muted">
      {t("focus.terminal.onlyTerminal")}
    </span>
  );

  return (
    <div className={SETTINGS_CARD}>
      {hasTerminals && (
        <Row label={t("focus.terminal.exitCode")}>
          <Switch
            checked={rules.exitCode}
            label={t("focus.terminal.exitCode")}
            onChange={(exitCode) => onChange({ ...rules, exitCode })}
          />
          <span className="text-fg-secondary">{t("focus.terminal.exitCodeHint")}</span>
          {onlyTerminal}
          <span className="text-fg-subtle">{t(hostTextKey("focus.terminal.exitCodeScope"))}</span>
        </Row>
      )}
      <Row label={t("focus.terminal.keywords")}>
        <Switch
          checked={rules.keywordMatch}
          label={t("focus.terminal.keywords")}
          onChange={(keywordMatch) => onChange({ ...rules, keywordMatch })}
        />
        <FocusChipEditor
          words={rules.keywords}
          dimmed={!rules.keywordMatch}
          addLabel={t("focus.terminal.addKeyword")}
          removeLabel={(keyword) => t("focus.terminal.removeKeyword", { keyword })}
          onChange={(keywords) => onChange({ ...rules, keywords })}
        />
        <span className="text-fg-subtle">{t("focus.terminal.keywordsHint")}</span>
      </Row>
      <Row label={t("focus.terminal.ignore")}>
        <FocusChipEditor
          words={rules.ignore}
          addLabel={t("focus.terminal.addKeyword")}
          removeLabel={(keyword) => t("focus.terminal.removeIgnore", { keyword })}
          onChange={(ignore) => onChange({ ...rules, ignore })}
        />
        <span className="text-fg-subtle">{t("focus.terminal.ignoreHint")}</span>
      </Row>
      {hasTerminals && (
        <Row label={t("focus.terminal.allowExec")}>
          <Switch
            checked={rules.allowExec}
            label={t("focus.terminal.allowExec")}
            onChange={(allowExec) => onChange({ ...rules, allowExec })}
          />
          <span className="text-fg-secondary">{t("focus.terminal.allowExecHint")}</span>
          {onlyTerminal}
          {hasFiles && <span className="text-fg-subtle">{t("focus.terminal.allowExecFiles")}</span>}
        </Row>
      )}
      {hasTerminals && rules.allowExec && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-fg-secondary">
          <p>{t("focus.terminal.allowExecWarning")}</p>
          <ul className="mt-1 list-disc pl-4">
            <li>{t("focus.terminal.allowExecShown")}</li>
            <li>{t("focus.terminal.allowExecConfirm")}</li>
            <li>{t("focus.terminal.allowExecLimit")}</li>
          </ul>
        </div>
      )}
    </div>
  );
}
