/**
 * 负责人面板（v13 稿 d）：chip 触发，面板里先选类别——我自己 / Agent · 新对话 / Agent · 已有对话 /
 * 同事——选中的类别在原位展开：新对话可选工作区和模型，已有对话按工作区分组，同事可搜索。
 * 选择先记在草稿里，按「确定」才回调 `onConfirm`；「取消」、Esc、点面板外都只关面板（回调 `onCancel`）。
 *
 * 受控：当前值由调用方给，面板每次打开都按当前值重新起草稿。键盘：类别之间 ↑↓ / Home / End 切换，
 * 在类别上按 Enter 即确定；Esc 拦住冒泡，免得连带关掉外层弹窗。
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { DropdownShell } from "../../../shared/ui/overlay";
import type { AssigneeValue } from "../assigneeValue";
import { RecallTrigger } from "../colleague/RecallButton";
import { ISSUE_I18N_NS } from "../constants";
import { AssigneeChip, type AssigneeChipProps } from "./AssigneeChip";
import {
  currentWorkspaceOf,
  draftComplete,
  initialDraft,
  panelKinds,
  valueOfDraft,
  type PanelDraft,
} from "./assigneePanelLogic";
import { ColleagueList } from "./ColleagueList";
import {
  CHIP_POPOVER_OFFSET,
  COLLEAGUE_ASSIGN_ENABLED,
  PICKER_GROUPS,
  PICKER_KEYS,
  type PickerGroupKey,
} from "./constants";
import { ExistingThreadList } from "./ExistingThreadList";
import { NewThreadFields } from "./NewThreadFields";
import {
  ASSIGNEE_PANEL_KEY,
  ASSIGNEE_PANEL_REUSED_KEY,
  ASSIGNEE_PANEL_TEST_ID,
  type PanelKind,
} from "./panelConstants";
import { PanelKindOption } from "./PanelKindOption";
import { PANEL_CLASS, PANEL_FOOTER_CLASS, PANEL_FOOTER_SPACER_CLASS } from "./panelStyles";
import { moveIndex } from "./pickerOptions";
import { usePanelSources } from "./usePanelSources";

export interface AssigneePanelProps {
  value: AssigneeValue;
  /** 按「确定」（或在类别上按 Enter）：先回调新值，再收起面板。 */
  onConfirm: (next: AssigneeValue) => void;
  /** 取消（「取消」按钮、Esc、点面板外）：先收起面板，再回调。 */
  onCancel?: () => void;
  /** 只给这些分组的类别（默认三组都给，「同事」另受总开关控制）。 */
  groups?: readonly PickerGroupKey[];
  /** 不出现在「已有对话」里的对话（如任务的来源对话）。 */
  excludeThreadIds?: readonly string[];
  /** 不出现在「同事」里的人（Q276：刚派失败、已离开企业的那位）。 */
  excludeColleagueUuids?: readonly string[];
  /** 派出方「收回」（Q274）：给了就在面板底部出按钮，点了先关面板再回调。 */
  onRecall?: () => void;
  disabled?: boolean;
  /** 挂载即打开（看板「拖到进行中」）；不给时点 chip 打开。 */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 打开时先选中的类别（看板派单默认「新对话」）；不给时按当前值。 */
  initialKind?: PanelKind;
  /** 任务相关的对话（执行对话、来源对话），用来定「当前工作区」；不给时用窗口当前项目。 */
  contextThreadIds?: readonly string[];
  /** 「新对话」是否可选工作区和模型；入参带不了这两项的调用方（接入待办）关掉。 */
  newThreadOptions?: boolean;
  /** chip 左侧是否显示「负责」键名；外面已有行标题时（详情右栏）关掉。 */
  showLabel?: boolean;
  /** 负责的同事已离开企业（`colleagueLeftOf`）：chip 加小字，「同事」里不再列出、也不预选他。 */
  colleagueLeft?: boolean;
  /** chip 名字后的派任务小字（`sentChipNote`：待接受 / 已拒绝）。 */
  chipNote?: AssigneeChipProps["chipNote"];
}

const NO_IDS: readonly string[] = [];

export function AssigneePanel({
  value,
  onConfirm,
  onCancel,
  groups = PICKER_GROUPS,
  excludeThreadIds = NO_IDS,
  excludeColleagueUuids = NO_IDS,
  onRecall,
  disabled = false,
  defaultOpen = false,
  onOpenChange,
  initialKind,
  contextThreadIds = NO_IDS,
  newThreadOptions = true,
  showLabel = true,
  colleagueLeft = false,
  chipNote = null,
}: AssigneePanelProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const sources = usePanelSources();
  const kinds = useMemo(() => panelKinds(groups, COLLEAGUE_ASSIGN_ENABLED), [groups]);
  const currentWorkspace = currentWorkspaceOf(
    contextThreadIds,
    sources.threads,
    sources.pickableWorkspaces,
    sources.activeWorkspaceUuid,
  );
  const leftColleague = colleagueLeft ? (value.colleague ?? null) : null;
  const leftUuid = leftColleague?.userUuid;
  const hiddenColleagues = useMemo(
    () => (leftUuid ? [...excludeColleagueUuids, leftUuid] : excludeColleagueUuids),
    [excludeColleagueUuids, leftUuid],
  );
  const freshDraft = () =>
    initialDraft(value, kinds, { workspaceUuid: currentWorkspace, initialKind, colleagueLeft });
  const [open, setOpenState] = useState(defaultOpen);
  const [draft, setDraft] = useState<PanelDraft>(freshDraft);
  // 关面板有多条路（按钮、Esc、点外面、浮层自身的 dismiss），同一次关闭只回调一次。
  const openRef = useRef(defaultOpen);
  // 面板挂到 portal 比 `open` 变化晚一拍，等选中的类别真正挂上再给它焦点。
  const focusPending = useRef(defaultOpen);

  const setOpen = (next: boolean) => {
    openRef.current = next;
    setOpenState(next);
    onOpenChange?.(next);
  };
  const cancel = () => {
    if (!openRef.current) return;
    setOpen(false);
    onCancel?.();
  };
  const confirm = () => {
    if (!openRef.current || !draftComplete(draft)) return;
    openRef.current = false;
    onConfirm(valueOfDraft(value, draft));
    setOpen(false);
  };
  const changeOpen = (next: boolean) => {
    if (!next) {
      cancel();
      return;
    }
    if (openRef.current) return;
    setDraft(freshDraft());
    focusPending.current = true;
    setOpen(true);
  };
  const recall = () => {
    setOpen(false);
    onRecall?.();
  };

  const selectKind = (kind: PanelKind) => {
    focusPending.current = true;
    setDraft((prev) => ({ ...prev, kind }));
  };
  const onKindKeyDown = (event: KeyboardEvent, kind: PanelKind) => {
    const index = kinds.indexOf(kind);
    const keyMoves: Partial<Record<string, number>> = {
      [PICKER_KEYS.next]: moveIndex(index, 1, kinds.length),
      [PICKER_KEYS.prev]: moveIndex(index, -1, kinds.length),
      [PICKER_KEYS.first]: 0,
      [PICKER_KEYS.last]: kinds.length - 1,
    };
    const moved = keyMoves[event.key];
    const target = moved === undefined ? undefined : kinds[moved];
    if (target) {
      event.preventDefault();
      selectKind(target);
    } else if (event.key === PICKER_KEYS.pick) {
      event.preventDefault();
      confirm();
    }
  };
  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key !== PICKER_KEYS.close) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  const focusChecked = (node: HTMLButtonElement | null) => {
    if (!node || !focusPending.current) return;
    focusPending.current = false;
    node.focus();
  };
  const patch = (next: Partial<PanelDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const body = (kind: PanelKind) => {
    if (kind === "newThread" && newThreadOptions) {
      return (
        <NewThreadFields
          workspaceUuid={draft.workspaceUuid}
          modelKey={draft.modelKey}
          workspaces={sources.pickableWorkspaces}
          models={sources.models}
          defaultModelKey={sources.defaultModelKey}
          onWorkspaceChange={(workspaceUuid) => patch({ workspaceUuid })}
          onModelChange={(modelKey) => patch({ modelKey })}
        />
      );
    }
    if (kind === "existingThread") {
      return (
        <ExistingThreadList
          threads={sources.threads}
          workspaces={sources.workspaces}
          currentWorkspaceUuid={currentWorkspace}
          excludeThreadIds={excludeThreadIds}
          selectedId={draft.threadId}
          onSelect={(threadId) => patch({ threadId })}
        />
      );
    }
    if (kind === "colleague") {
      return (
        <ColleagueList
          selected={draft.colleague}
          excludeUuids={hiddenColleagues}
          leftColleague={leftColleague}
          onSelect={(colleague) => patch({ colleague })}
        />
      );
    }
    return null;
  };

  const title = t(ASSIGNEE_PANEL_KEY.title);
  return (
    <DropdownShell
      open={open}
      onOpenChange={changeOpen}
      role="dialog"
      offset={CHIP_POPOVER_OFFSET}
      className={PANEL_CLASS}
      floatingProps={{
        onKeyDown: onPanelKeyDown,
        "aria-label": title,
        "data-testid": ASSIGNEE_PANEL_TEST_ID.panel,
      }}
      trigger={({ ref, getReferenceProps }) => (
        <AssigneeChip
          chipRef={ref}
          referenceProps={getReferenceProps({
            onKeyDown: (event: KeyboardEvent) => {
              if (open && event.key === PICKER_KEYS.close) onPanelKeyDown(event);
              else if (!open && event.key === PICKER_KEYS.next) {
                event.preventDefault();
                changeOpen(true);
              }
            },
          })}
          value={value}
          threads={sources.threads}
          open={open}
          disabled={disabled}
          showLabel={showLabel}
          colleagueLeft={colleagueLeft}
          chipNote={chipNote}
        />
      )}
    >
      <div role="radiogroup" aria-label={title}>
        {kinds.map((kind) => (
          <PanelKindOption
            key={kind}
            kind={kind}
            checked={draft.kind === kind}
            buttonRef={draft.kind === kind ? focusChecked : undefined}
            onSelect={() => selectKind(kind)}
            onKeyDown={(event) => onKindKeyDown(event, kind)}
          >
            {draft.kind === kind ? body(kind) : null}
          </PanelKindOption>
        ))}
      </div>
      <div className={PANEL_FOOTER_CLASS}>
        {onRecall && <RecallTrigger onClick={recall} />}
        <span className={PANEL_FOOTER_SPACER_CLASS} />
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.GHOST}
          data-testid={ASSIGNEE_PANEL_TEST_ID.cancel}
          onClick={cancel}
        >
          {t(ASSIGNEE_PANEL_REUSED_KEY.cancel)}
        </ActionButton>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          data-testid={ASSIGNEE_PANEL_TEST_ID.confirm}
          disabled={!draftComplete(draft)}
          onClick={confirm}
        >
          {t(ASSIGNEE_PANEL_KEY.confirm)}
        </ActionButton>
      </div>
    </DropdownShell>
  );
}
