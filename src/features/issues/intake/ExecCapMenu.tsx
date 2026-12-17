import { Check, ShieldCheck, ShieldOff } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ExecChoice } from "../../../generated/commands";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { ExecCapAllowlistBox } from "./ExecCapAllowlistBox";
import { EXEC_CHOICE } from "./execCapConstants";
import {
  EXEC_CAP_ALERT_CLASS,
  EXEC_CAP_CHIP_ICON_SIZE,
  EXEC_CAP_CHOICES,
  EXEC_CAP_DEFAULT_LINE_CLASS,
  EXEC_CAP_DEFAULT_VALUE_CLASS,
  EXEC_CAP_FOOT_CLASS,
  EXEC_CAP_LINKS_CLASS,
  EXEC_CAP_OPTION_BODY_CLASS,
  EXEC_CAP_OPTION_CLASS,
  EXEC_CAP_OPTION_DESC_CLASS,
  EXEC_CAP_OPTION_DESC_KEY,
  EXEC_CAP_OPTION_ICON_CLASS,
  EXEC_CAP_OPTION_ICON_SIZE,
  EXEC_CAP_OPTION_LIST_CLASS,
  EXEC_CAP_OPTION_NAME_CLASS,
  EXEC_CAP_OPTION_NAME_SELECTED_CLASS,
  EXEC_CAP_OPTION_SELECTED_CLASS,
  EXEC_CAP_ROW_KEY,
  EXEC_CAP_ROW_TEST_ID,
  EXEC_CAP_TEXT_BUTTON_CLASS,
  EXEC_CAP_VALUE_KEY,
  EXEC_CAP_WHY_CLASS,
} from "./execCapRowConstants";
import { execCapAllowlistMode, execCapWhy, type ExecCapAssigner } from "./execCapRowLogic";
import type { ExecCapRowModel } from "./execCapRowModel";

export interface ExecCapMenuProps {
  row: ExecCapRowModel;
  /** 派发人；外部来源的任务没有，白名单那一块不出。 */
  assigner: ExecCapAssigner | null;
  /** 有设值或恢复默认值在进行：选项和「恢复默认值」禁用。 */
  busy: boolean;
  /** 最近一次设值或恢复默认值的错误；没有为 null。 */
  error: unknown;
  onPick: (choice: ExecChoice) => void;
  onReset: () => void;
  onOpenRules: () => void;
  /** 白名单加入或移出成功之后。 */
  onAllowlistChanged: () => void;
  /** 当前时间，测试可固定。 */
  now?: number;
}

/**
 * 「运行命令」下拉的内容：允许 / 不允许两项（各带一行说明，当前生效的打勾），下面是默认值和原因、
 * 白名单那一块、「恢复默认值」（本人改过才有）和「管理默认规则」。宿主说这一条不能手动改时两项都禁用。
 */
export function ExecCapMenu({
  row,
  assigner,
  busy,
  error,
  onPick,
  onReset,
  onOpenRules,
  onAllowlistChanged,
  now,
}: ExecCapMenuProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const why = execCapWhy(row.defaultReason, assigner, t);
  const allowlistMode = execCapAllowlistMode(row.defaultReason);

  return (
    <>
      <div
        role="listbox"
        aria-label={t(EXEC_CAP_ROW_KEY.label)}
        className={EXEC_CAP_OPTION_LIST_CLASS}
      >
        {EXEC_CAP_CHOICES.map((choice) => {
          const selected = choice === row.value;
          const Icon = choice === EXEC_CHOICE.allow ? ShieldCheck : ShieldOff;
          return (
            <button
              key={choice}
              type="button"
              role="option"
              aria-selected={selected}
              disabled={busy || !row.editable}
              data-testid={EXEC_CAP_ROW_TEST_ID.option}
              data-value={choice}
              className={`${EXEC_CAP_OPTION_CLASS} ${selected ? EXEC_CAP_OPTION_SELECTED_CLASS : ""}`}
              onClick={() => onPick(choice)}
            >
              <Icon
                size={EXEC_CAP_OPTION_ICON_SIZE}
                aria-hidden
                className={EXEC_CAP_OPTION_ICON_CLASS}
              />
              <span className={EXEC_CAP_OPTION_BODY_CLASS}>
                <span
                  className={
                    selected ? EXEC_CAP_OPTION_NAME_SELECTED_CLASS : EXEC_CAP_OPTION_NAME_CLASS
                  }
                >
                  {t(EXEC_CAP_VALUE_KEY[choice])}
                </span>
                <span className={EXEC_CAP_OPTION_DESC_CLASS}>
                  {t(EXEC_CAP_OPTION_DESC_KEY[choice])}
                </span>
              </span>
              {selected && (
                <Check
                  size={EXEC_CAP_CHIP_ICON_SIZE}
                  aria-hidden
                  className={EXEC_CAP_OPTION_ICON_CLASS}
                />
              )}
            </button>
          );
        })}
      </div>
      <div className={EXEC_CAP_FOOT_CLASS}>
        <p className={EXEC_CAP_DEFAULT_LINE_CLASS}>
          <span>{t(EXEC_CAP_ROW_KEY.defaultLabel)}</span>
          <span className={EXEC_CAP_DEFAULT_VALUE_CLASS}>
            {t(EXEC_CAP_VALUE_KEY[row.defaultValue])}
          </span>
        </p>
        {why !== null && <p className={EXEC_CAP_WHY_CLASS}>{why}</p>}
        {assigner !== null && allowlistMode !== null && (
          <ExecCapAllowlistBox
            mode={allowlistMode}
            assigner={assigner}
            onChanged={onAllowlistChanged}
            now={now}
          />
        )}
        {error !== null && (
          <p role="alert" className={EXEC_CAP_ALERT_CLASS} data-testid={EXEC_CAP_ROW_TEST_ID.error}>
            {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
          </p>
        )}
        <div className={EXEC_CAP_LINKS_CLASS}>
          {row.resettable && row.editable && (
            <button
              type="button"
              className={EXEC_CAP_TEXT_BUTTON_CLASS}
              disabled={busy}
              data-testid={EXEC_CAP_ROW_TEST_ID.reset}
              onClick={onReset}
            >
              {t(EXEC_CAP_ROW_KEY.reset)}
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className={EXEC_CAP_TEXT_BUTTON_CLASS}
            data-testid={EXEC_CAP_ROW_TEST_ID.rules}
            onClick={onOpenRules}
          >
            {t(EXEC_CAP_ROW_KEY.rules)}
          </button>
        </div>
      </div>
    </>
  );
}
