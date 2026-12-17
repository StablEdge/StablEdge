import { useState } from "react";
import { Plus } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { findAllowlistEntry } from "../allowlist/allowlistLogic";
import { useDispatchAllowlistStore } from "../allowlist/allowlistStore";
import { remainingTerm, termChoiceExpiresAt } from "../allowlist/allowlistTerm";
import { AllowlistTermRadios } from "../allowlist/AllowlistTermRadios";
import { allowlistFailureText, remainingTermText } from "../allowlist/allowlistText";
import { ALLOWLIST_TERM_CHOICE, type AllowlistTermChoice } from "../allowlist/constants";
import { ISSUE_I18N_NS } from "../constants";
import {
  EXEC_CAP_ALERT_CLASS,
  EXEC_CAP_ALLOWLIST_ADD_CLASS,
  EXEC_CAP_ALLOWLIST_BOX_CLASS,
  EXEC_CAP_ALLOWLIST_LISTED_CLASS,
  EXEC_CAP_ALLOWLIST_MODE,
  EXEC_CAP_ALLOWLIST_TITLE_CLASS,
  EXEC_CAP_DEFAULT_VALUE_CLASS,
  EXEC_CAP_ROW_KEY,
  EXEC_CAP_ROW_TEST_ID,
  EXEC_CAP_SMALL_ICON_SIZE,
  EXEC_CAP_TEXT_BUTTON_CLASS,
  type ExecCapAllowlistMode,
} from "./execCapRowConstants";
import { execCapAssignerName, type ExecCapAssigner } from "./execCapRowLogic";

export interface ExecCapAllowlistBoxProps {
  mode: ExecCapAllowlistMode;
  assigner: ExecCapAssigner;
  /** 加入或移出成功之后：让「运行命令」那一行重查一次，默认值可能跟着变了。 */
  onChanged: () => void;
  /** 当前时间，测试可固定。 */
  now?: number;
}

/**
 * 「运行命令」菜单里白名单那一块。派发人不在名单（或已到期）：选期限、点「加入白名单」；已在名单：
 * 显示还剩多久，可以移出。名单读写走 `allowlistStore`，都要联网，失败的原因显示在这一块下面。
 * 加入或移出只改默认值，本人为这条任务手动选过的值不动。
 */
export function ExecCapAllowlistBox({ mode, assigner, onChanged, now }: ExecCapAllowlistBoxProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const view = useDispatchAllowlistStore((state) => state.view);
  const pendingUserUuid = useDispatchAllowlistStore((state) => state.pendingUserUuid);
  const actionError = useDispatchAllowlistStore((state) => state.actionError);
  const save = useDispatchAllowlistStore((state) => state.save);
  const remove = useDispatchAllowlistStore((state) => state.remove);
  const [choice, setChoice] = useState<AllowlistTermChoice>(ALLOWLIST_TERM_CHOICE.forever);
  const [customDate, setCustomDate] = useState("");
  const current = now ?? Date.now();
  const busy = pendingUserUuid !== null;

  const failure = actionError !== null && (
    <p
      role="alert"
      className={EXEC_CAP_ALERT_CLASS}
      data-testid={EXEC_CAP_ROW_TEST_ID.allowlistError}
    >
      {allowlistFailureText(actionError, view?.maxActive ?? null, t)}
    </p>
  );

  if (mode === EXEC_CAP_ALLOWLIST_MODE.listed) {
    const entry = findAllowlistEntry(view, assigner.userUuid);
    const moveOut = async () => {
      if (await remove(assigner.userUuid)) onChanged();
    };
    return (
      <>
        <div className={EXEC_CAP_ALLOWLIST_LISTED_CLASS}>
          <span>{t(EXEC_CAP_ROW_KEY.allowlistTerm)}</span>
          {entry && (
            <span className={EXEC_CAP_DEFAULT_VALUE_CLASS}>
              {remainingTermText(remainingTerm(entry, current), t)}
            </span>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className={EXEC_CAP_TEXT_BUTTON_CLASS}
            disabled={busy}
            data-testid={EXEC_CAP_ROW_TEST_ID.allowlistRemove}
            onClick={() => void moveOut()}
          >
            {t(EXEC_CAP_ROW_KEY.allowlistRemove)}
          </button>
        </div>
        {failure}
      </>
    );
  }

  const again = mode === EXEC_CAP_ALLOWLIST_MODE.rejoin;
  const expiresAt = termChoiceExpiresAt(choice, customDate, current);
  const add = async () => {
    if (expiresAt === undefined) return;
    if (await save(assigner.userUuid, expiresAt)) onChanged();
  };

  return (
    <div className={EXEC_CAP_ALLOWLIST_BOX_CLASS}>
      <p className={EXEC_CAP_ALLOWLIST_TITLE_CLASS}>
        {t(again ? EXEC_CAP_ROW_KEY.allowlistRejoinTitle : EXEC_CAP_ROW_KEY.allowlistAddTitle, {
          name: execCapAssignerName(assigner, t),
        })}
      </p>
      <AllowlistTermRadios
        value={choice}
        onChange={setChoice}
        customDate={customDate}
        onCustomDateChange={setCustomDate}
        disabled={busy}
        now={now}
      />
      <button
        type="button"
        className={EXEC_CAP_ALLOWLIST_ADD_CLASS}
        disabled={busy || expiresAt === undefined}
        data-testid={EXEC_CAP_ROW_TEST_ID.allowlistAdd}
        onClick={() => void add()}
      >
        <Plus size={EXEC_CAP_SMALL_ICON_SIZE} aria-hidden />
        <span>{t(again ? EXEC_CAP_ROW_KEY.rejoin : EXEC_CAP_ROW_KEY.allowlistAdd)}</span>
      </button>
      {failure}
    </div>
  );
}
