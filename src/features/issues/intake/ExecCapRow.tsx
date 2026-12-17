/**
 * 任务详情里的「运行命令」下拉行（详情稿 v13）：别人派来、还没结束的任务上，Agent 能不能在本机运行命令、
 * 用浏览器、联网和插件。
 *
 * - 按钮显示当前生效值，点开选「允许 / 不允许」，选中即生效，两个方向都能改；选回默认值就是清掉手动值；
 * - 按钮旁的小字写明这个值的来源：本人改的，或默认值来自哪里。白名单到期给「重新加入白名单」，
 *   上级关系没确认给「重新确认」（重查一次，宿主会再向后端拉）；
 * - 菜单下半部分是默认值和原因、把派发人加入白名单（或移出）、「恢复默认值」、「管理默认规则」。
 *
 * 值和原因全部由宿主算好（`useExecCapState`），不适用的任务整行不渲染。它说的是交给 Agent 之后的事，
 * 放在详情右栏「授权上限」下面，负责人是我自己时不放（`detail/DetailSide`）。
 */
import { useEffect, useState, type KeyboardEvent } from "react";
import { ChevronDown, ShieldCheck, ShieldOff } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ExecChoice, IssueRecord } from "../../../generated/commands";
import { emitUiEvent } from "../../../platform/emit";
import { EVENT } from "../../../platform/events";
import { logger } from "../../../platform/log";
import { DropdownShell } from "../../../shared/ui/overlay";
import { findAllowlistEntry } from "../allowlist/allowlistLogic";
import { useDispatchAllowlistStore } from "../allowlist/allowlistStore";
import { remainingTerm } from "../allowlist/allowlistTerm";
import {
  CHIP_CLASS,
  CHIP_KEY_CLASS,
  CHIP_POPOVER_OFFSET,
  CHIP_VALUE_CLASS,
  PICKER_KEYS,
} from "../assignee/constants";
import { ISSUE_I18N_NS } from "../constants";
import { EXEC_CAP_TEST_ID, EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";
import { ExecCapMenu } from "./ExecCapMenu";
import {
  EXEC_CAP_CHIP_ICON_SIZE,
  EXEC_CAP_FOLLOW_UP,
  EXEC_CAP_LINE_CLASS,
  EXEC_CAP_MENU_CLASS,
  EXEC_CAP_NOTE_CLASS,
  EXEC_CAP_PICK,
  EXEC_CAP_ROW_CLASS,
  EXEC_CAP_ROW_KEY,
  EXEC_CAP_ROW_LABEL_CLASS,
  EXEC_CAP_ROW_TEST_ID,
  EXEC_CAP_RULES_TAB,
  EXEC_CAP_SMALL_ICON_SIZE,
  EXEC_CAP_TEXT_BUTTON_CLASS,
  EXEC_CAP_VALUE_KEY,
} from "./execCapRowConstants";
import { execCapAssigner, execCapFollowUp, execCapNote, execCapPick } from "./execCapRowLogic";
import { useExecCapState } from "./useExecCapState";

function openDefaultRules(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: EXEC_CAP_RULES_TAB }).catch((error: unknown) =>
    logger.warn("[issues] open exec cap rules failed", error),
  );
}

export interface IssueExecCapRowProps {
  issue: IssueRecord;
  /** 当前时间，测试可固定。 */
  now?: number;
}

export function IssueExecCapRow({ issue, now }: IssueExecCapRowProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { row, busy, error, choose, reset, reload } = useExecCapState(issue.id);
  const [open, setOpen] = useState(false);
  const view = useDispatchAllowlistStore((state) => state.view);
  const refresh = useDispatchAllowlistStore((state) => state.refresh);
  const clearActionError = useDispatchAllowlistStore((state) => state.clearActionError);
  const assigner = execCapAssigner(issue);
  // 名单用到时才读：菜单开着（显示期限，失败提示要带名额上限），或默认值来自白名单（小字里带期限）。
  const wantsAllowlist =
    assigner !== null && (open || row?.defaultReason === EXEC_DEFAULT_REASON.allowlisted);

  useEffect(() => {
    if (wantsAllowlist) void refresh();
  }, [wantsAllowlist, refresh]);

  if (!row) return null;

  const changeOpen = (next: boolean) => {
    setOpen(next);
    // 上次（或设置页）留下的白名单失败提示不带到这次。
    if (next) clearActionError();
  };

  // Esc 只关菜单，不连带关外层的详情弹窗。
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== PICKER_KEYS.close) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  };

  const pick = async (choice: ExecChoice) => {
    const action = execCapPick(row, choice);
    let ok = true;
    if (action === EXEC_CAP_PICK.choose) ok = await choose(choice);
    else if (action === EXEC_CAP_PICK.reset) ok = await reset();
    // 失败时菜单留着，错误显示在菜单里。
    if (ok) setOpen(false);
  };

  const entry = assigner ? findAllowlistEntry(view, assigner.userUuid) : null;
  const term = entry ? remainingTerm(entry, now ?? Date.now()) : null;
  const label = t(EXEC_CAP_ROW_KEY.label);
  const valueText = t(EXEC_CAP_VALUE_KEY[row.value]);
  const followUp = execCapFollowUp(row);
  const rejoin = followUp === EXEC_CAP_FOLLOW_UP.rejoin && assigner !== null;
  const recheck = followUp === EXEC_CAP_FOLLOW_UP.recheck;
  const Icon = row.value === EXEC_CHOICE.allow ? ShieldCheck : ShieldOff;

  return (
    <div className={EXEC_CAP_ROW_CLASS} data-testid={EXEC_CAP_TEST_ID.row}>
      <span className={EXEC_CAP_ROW_LABEL_CLASS}>{label}</span>
      <div className={EXEC_CAP_LINE_CLASS}>
        <DropdownShell
          open={open}
          onOpenChange={changeOpen}
          role="dialog"
          offset={CHIP_POPOVER_OFFSET}
          className={EXEC_CAP_MENU_CLASS}
          floatingProps={{
            onKeyDown,
            "aria-label": label,
            "data-testid": EXEC_CAP_ROW_TEST_ID.menu,
          }}
          trigger={({ ref, getReferenceProps }) => (
            <button
              {...getReferenceProps({
                onKeyDown: (event: KeyboardEvent) => {
                  if (open) onKeyDown(event);
                },
              })}
              ref={ref}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-label={`${label} ${valueText}`}
              data-testid={EXEC_CAP_ROW_TEST_ID.chip}
              className={CHIP_CLASS}
            >
              <Icon size={EXEC_CAP_CHIP_ICON_SIZE} aria-hidden className="flex-none" />
              <span className={CHIP_VALUE_CLASS}>{valueText}</span>
              <ChevronDown size={EXEC_CAP_SMALL_ICON_SIZE} aria-hidden className={CHIP_KEY_CLASS} />
            </button>
          )}
        >
          <ExecCapMenu
            row={row}
            assigner={assigner}
            busy={busy}
            error={error}
            onPick={(choice) => void pick(choice)}
            onReset={() => void reset()}
            onOpenRules={() => {
              setOpen(false);
              openDefaultRules();
            }}
            onAllowlistChanged={reload}
            now={now}
          />
        </DropdownShell>
        <span className={EXEC_CAP_NOTE_CLASS} data-testid={EXEC_CAP_ROW_TEST_ID.note}>
          {execCapNote(row, term, t)}
        </span>
        {!open && (rejoin || recheck) && (
          <button
            type="button"
            className={EXEC_CAP_TEXT_BUTTON_CLASS}
            data-testid={EXEC_CAP_ROW_TEST_ID.followUp}
            onClick={() => (rejoin ? changeOpen(true) : reload())}
          >
            {t(rejoin ? EXEC_CAP_ROW_KEY.rejoin : EXEC_CAP_ROW_KEY.recheck)}
          </button>
        )}
      </div>
    </div>
  );
}
