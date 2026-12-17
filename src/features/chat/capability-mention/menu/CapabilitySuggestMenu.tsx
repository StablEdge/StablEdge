/**
 * 输入框里 `/` 唤出的能力菜单（替代 `SkillSuggestMenu` 的渲染）：技能 / 插件 / MCP / CLI 四组，
 * 顶部分类 tab，底部按键提示。面板、行高、锚点照抄 `SkillSuggestMenu`（与输入框等宽、贴在
 * 输入框上方）。
 *
 * 键盘由 `useComposerHandlers` 通过登记表转给这里（`dispatchCapabilityMenuKey`）；同一处还
 * 登记当前档位，输入框包裹的状态同步与悬停卡据此判断本地能力能不能用。
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { UiChatMode } from "../../../../entities/chat";
import { CHAT_MODE_LABEL_KEY } from "../../../../components/Chat/chatModeLabels";
import { CascaderShell } from "../../../../shared/ui/overlay";
import {
  SKILL_MENU_IDX_ATTR,
  SKILL_MENU_LIST_CLASS,
  SKILL_MENU_LIST_MAX_HEIGHT_PX,
  SKILL_MENU_PANEL_CLASS,
  SKILL_MENU_ROW_GAP_PX,
} from "../../../../components/Chat/SkillSuggestMenu";
import type { ChatAutocompleteHandle } from "../../../../components/Chat/useChatAutocomplete";
import { CapabilityMenuFooter, CapabilityMenuTabs } from "./CapabilityMenuChrome";
import { CapabilityMenuNotice, CapabilityMenuOpenFailed } from "./CapabilityMenuNotices";
import { CapabilityMenuRow } from "./CapabilityMenuRow";
import { isSelectableMenuRow } from "./capabilityMenuRows";
import { useCapabilitySnapshotStore } from "../catalog/capabilitySnapshotStore";
import {
  registerComposerCapability,
  type ComposerCapabilityEntry,
} from "../composer/composerCapabilityRegistry";
import { useCapabilityMenu } from "./useCapabilityMenu";
import { CAPABILITY_LOCAL_TOOL_MODES } from "../ref/constants";
import { useComposerCapabilitySync } from "../composer/useComposerCapabilitySync";

/** 弹层与输入框上沿的间距（px），同 `SkillSuggestMenu`。 */
const MENU_OFFSET_PX = 8;
const MENU_ANCHOR_CLASS = "pointer-events-none absolute inset-x-0 top-0 h-0";

export interface CapabilitySuggestMenuProps {
  autocomplete: ChatAutocompleteHandle;
  threadId: string | null | undefined;
  chatMode: UiChatMode;
  editableRef: RefObject<HTMLDivElement | null>;
  onMutate: () => void;
  /** 「切到 Agent ›」；不能用 Agent 时不传。 */
  onSwitchToAgent?: () => void;
}

export function CapabilitySuggestMenu({
  autocomplete,
  threadId,
  chatMode,
  editableRef,
  onMutate,
  onSwitchToAgent,
}: CapabilitySuggestMenuProps) {
  const { t } = useTranslation("chat");
  const { showSkillMenu, setShowSkillMenu, skillFilter, allSkills, insertSkill, skillMenuRef } =
    autocomplete;
  const close = () => setShowSkillMenu(false);
  // 只有档位本身不给本地能力时才写出模式名。
  const modeLabelKey = CAPABILITY_LOCAL_TOOL_MODES.has(chatMode)
    ? undefined
    : CHAT_MODE_LABEL_KEY[chatMode];
  const menu = useCapabilityMenu({
    open: showSkillMenu,
    query: skillFilter,
    skills: allSkills,
    threadId,
    chatMode,
    editableRef,
    onPickSkill: insertSkill,
    onClose: close,
    onMutate,
    onReopen: autocomplete.checkTriggers,
  });
  const cli = useCapabilitySnapshotStore((s) => s.cli);
  const listRef = useRef<HTMLDivElement>(null);
  useComposerCapabilitySync(editableRef, menu.localAllowed);

  // 登记表每次读最新值：键盘处理、档位、切到 Agent。
  const entryRef = useRef<ComposerCapabilityEntry>({ localAllowed: true, handleKey: () => false });
  entryRef.current = {
    localAllowed: menu.localAllowed,
    modeLabelKey,
    threadKey: menu.threadKey,
    switchToAgent: onSwitchToAgent,
    handleKey: menu.handleKey,
  };
  useEffect(() => {
    const el = editableRef.current;
    if (!el) return;
    return registerComposerCapability(el, () => entryRef.current);
  }, [editableRef]);

  // 选中行始终可见：只滚列表自身到最近边。
  useLayoutEffect(() => {
    if (!showSkillMenu) return;
    listRef.current
      ?.querySelector(`[${SKILL_MENU_IDX_ATTR}="${menu.activeIdx}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [menu.activeIdx, menu.rows, showSkillMenu]);

  const switchToAgent = onSwitchToAgent
    ? () => {
        onSwitchToAgent();
        editableRef.current?.focus();
      }
    : undefined;

  return (
    <CascaderShell
      within="panel"
      open={showSkillMenu}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
      placement="top-start"
      role="listbox"
      offset={MENU_OFFSET_PX}
      matchTriggerWidth
      panelRef={skillMenuRef}
      className={SKILL_MENU_PANEL_CLASS}
      trigger={({ ref }) => <span ref={ref} aria-hidden className={MENU_ANCHOR_CLASS} />}
    >
      {/* 面板里的按下不抢输入框焦点：键盘始终留在输入框上。 */}
      <div className="contents" onMouseDown={(event) => event.preventDefault()}>
        <CapabilityMenuTabs tab={menu.tab} counts={menu.counts} onTab={menu.setTab} />
        <div
          ref={listRef}
          data-testid="capability-menu-list"
          className={SKILL_MENU_LIST_CLASS}
          style={{ maxHeight: SKILL_MENU_LIST_MAX_HEIGHT_PX, rowGap: SKILL_MENU_ROW_GAP_PX }}
        >
          {menu.openFailed !== null && <CapabilityMenuOpenFailed name={menu.openFailed} />}
          {menu.rows.map((row, index) => {
            if (!isSelectableMenuRow(row)) {
              return (
                <CapabilityMenuNotice
                  key={`${row.type}:${"kind" in row ? row.kind : index}`}
                  row={row}
                  query={menu.query}
                  tab={menu.tab}
                  onGo={menu.goDomain}
                  onSwitchToAgent={switchToAgent}
                  modeLabel={modeLabelKey ? t(modeLabelKey) : undefined}
                />
              );
            }
            const idx = menu.selectIndex.get(row) ?? -1;
            const serverId = row.type === "item" ? row.entry.item?.serverId : undefined;
            const cliEntry =
              row.type === "item" && row.entry.kind === "cli"
                ? cli.find((tool) => tool.name === row.entry.item?.ref.target)
                : undefined;
            return (
              <CapabilityMenuRow
                key={row.type === "more" ? `more:${row.kind}` : `${row.type}:${row.entry.pinKey}`}
                row={row}
                idx={idx}
                active={idx === menu.activeIdx}
                query={menu.query}
                pinned={row.type === "item" && menu.pinned.has(row.entry.pinKey)}
                toolCount={serverId ? (menu.toolCounts[serverId] ?? null) : null}
                versionTag={cliEntry?.version ?? null}
                opening={row.type === "item" && menu.opening === row.entry.pinKey}
                onHover={menu.setActiveIdx}
                onPick={menu.pick}
                onTogglePin={menu.togglePin}
                onToggleExpand={menu.setServerExpanded}
              />
            );
          })}
        </div>
        <CapabilityMenuFooter onManage={() => menu.goDomain("all")} />
      </div>
    </CascaderShell>
  );
}
