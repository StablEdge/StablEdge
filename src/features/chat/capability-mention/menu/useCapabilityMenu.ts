/**
 * 「/」菜单的状态与动作：tab、MCP 服务器展开、键盘选中行、插入 / 跳转。
 *
 * 键盘照稿第 1 节：↑↓ 在可选行之间移动；Enter / Tab 选中（没有可选行时不拦，回车照常发送）；
 * Esc 关闭；当前行是可用的 MCP 服务器时 → 展开工具，← 在工具行或已展开的服务器行上收起并
 * 回到服务器行；其余情况 ← → 照常移动光标。
 * 选中不可用的行不插入，跳到能力页对应位置（「去处理」；没有去处理的如「正在启用」什么都不做）；
 * 选中「其余 N 个」切到该分类。选中功力包插入包 chip（成员发送时才展开）。选中本对话没打开的工作区插件（稿 ⑥）：先打开工作区再插入，打开
 * 期间该行显示「正在打开…」、不接受别的选择；失败不插入，光标回到触发词、菜单重新打开并显示一行失败提示。
 *
 * 键盘导航见 `useCapabilityMenuKeys`，菜单行的数据组装见 `useCapabilityMenuData`。
 */
import { useCallback, useState, type RefObject } from "react";
import type { UiChatMode } from "../../../../entities/chat";
import type { SkillBrief } from "../../../../components/Chat/chatHelpers";
import { useSkillPins } from "../../../../components/Chat/skillPins";
import {
  openAbilityDomain,
  openCapabilityRef,
  type AbilityDomainTarget,
} from "../../chips/chatChipOpeners";
import { activationThreadKey } from "../../../plugin-workspace/pluginActivationStore";
import { insertCapabilityAtTrigger, insertChipAtTrigger } from "../ref/capabilityInsert";
import { createPackChip } from "../../power-pack/ref/packChip";
import { usePowerPacks } from "../../power-pack/powerPackStore";
import { needsWorkspaceOpen } from "../catalog/capabilityPluginSources";
import {
  isCapabilityMenuEntryUsable,
  parseCapabilityMenuQuery,
  type CapabilityMenuSelectableRow,
  type CapabilityMenuTab,
} from "./capabilityMenuRows";
import {
  captureTriggerCaret,
  insertCapabilityAfterOpen,
  openPluginWorkspaceForMention,
  restoreTriggerCaret,
} from "../composer/capabilityWorkspaceOpen";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_FIX_CODE } from "../ref/constants";
import { useCapabilityCatalog } from "../catalog/useCapabilityCatalog";
import { useCapabilityMenuData, useServerToolCounts } from "./useCapabilityMenuData";
import { clampIdx, useCapabilityMenuKeys } from "./useCapabilityMenuKeys";

export interface UseCapabilityMenuParams {
  open: boolean;
  /** 「/」之后的原始过滤词（可带 `mcp:` 等分类前缀）。 */
  query: string;
  skills: readonly SkillBrief[];
  threadId: string | null | undefined;
  chatMode: UiChatMode;
  editableRef: RefObject<HTMLDivElement | null>;
  onPickSkill: (name: string) => void;
  onClose: () => void;
  onMutate: () => void;
  /** 重新按光标前的文字判断触发词（工作区打开失败后把菜单重新打开）。 */
  onReopen?: () => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export function useCapabilityMenu({
  open,
  query,
  skills,
  threadId,
  chatMode,
  editableRef,
  onPickSkill,
  onClose,
  onMutate,
  onReopen,
}: UseCapabilityMenuParams) {
  const parsed = parseCapabilityMenuQuery(query);
  const [manualTab, setManualTab] = useState<CapabilityMenuTab>("all");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [activeIdx, setActiveIdx] = useState(0);
  /** 正在打开工作区的那一行（pinKey）。 */
  const [opening, setOpening] = useState<string | null>(null);
  /** 刚刚打开失败的插件名；菜单收起、过滤词或 tab 变了就清掉。 */
  const [openFailed, setOpenFailed] = useState<string | null>(null);
  const tab: CapabilityMenuTab = parsed.tab ?? manualTab;
  const text = parsed.text.trim();
  const threadKey = activationThreadKey(threadId);

  // 菜单收起时复位；tab / 过滤词变了选中第一行（渲染期按上一次的键比较，不走 effect）。
  if (!open && (manualTab !== "all" || expanded.size > 0 || openFailed !== null)) {
    setManualTab("all");
    setExpanded(EMPTY_SET);
    setOpenFailed(null);
  }
  const resetKey = `${open}|${tab}|${text}`;
  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    setActiveIdx(0);
    // 只有 tab / 过滤词变了才清失败提示；失败后菜单重新打开（open 翻转）时要留着它。
    if (lastResetKey.startsWith(`${open}|`)) setOpenFailed(null);
  }

  const toolQuery = tab === "all" || tab === "mcp" ? text : "";
  const catalog = useCapabilityCatalog({ threadId, chatMode, open, query: toolQuery });
  const { pinned, toggle: togglePin } = useSkillPins();
  const toolCounts = useServerToolCounts();
  const packs = usePowerPacks(open);
  const { rows, counts, selectable, selectIndex } = useCapabilityMenuData({
    packs,
    skills,
    catalog,
    text,
    tab,
    expanded,
    pinned,
  });
  const current = clampIdx(activeIdx, selectable.length);

  const { loadTools } = catalog;
  const setServerExpanded = useCallback(
    (serverId: string, next: boolean) => {
      setExpanded((prev) => {
        if (prev.has(serverId) === next) return prev;
        const out = new Set(prev);
        if (next) out.add(serverId);
        else out.delete(serverId);
        return out;
      });
      if (next) void loadTools(serverId);
    },
    [loadTools],
  );

  const goDomain = useCallback(
    (domain: AbilityDomainTarget) => {
      openAbilityDomain(domain);
      onClose();
    },
    [onClose],
  );

  const openThenInsert = useCallback(
    async (item: CapabilityItem, pinKey: string) => {
      const el = editableRef.current;
      if (!el || !item.workspace) return;
      const saved = captureTriggerCaret(el);
      setOpenFailed(null);
      setOpening(pinKey);
      const opened = await openPluginWorkspaceForMention(item.workspace, threadKey);
      setOpening(null);
      if (!opened) {
        restoreTriggerCaret(el, saved);
        onReopen?.();
        setOpenFailed(item.ref.title);
        return;
      }
      insertCapabilityAfterOpen(el, saved, item.ref);
      onClose();
      onMutate();
      el.focus();
    },
    [editableRef, threadKey, onClose, onMutate, onReopen],
  );

  const pick = useCallback(
    (row: CapabilityMenuSelectableRow | undefined) => {
      if (!row || opening !== null) return;
      if (row.type === "more") {
        setManualTab(row.kind);
        setActiveIdx(0);
        return;
      }
      const { entry } = row;
      const { pack } = entry;
      if (pack) {
        const el = editableRef.current;
        if (!el) return;
        insertChipAtTrigger(el, () => createPackChip({ id: pack.id, name: pack.name }));
        onClose();
        onMutate();
        el.focus();
        return;
      }
      if (!entry.item) {
        onPickSkill(entry.name);
        return;
      }
      if (!isCapabilityMenuEntryUsable(entry)) {
        const reason = entry.item.reason;
        if (reason && CAPABILITY_FIX_CODE[reason] === null) return;
        openCapabilityRef(entry.item.ref);
        onClose();
        return;
      }
      if (needsWorkspaceOpen(entry.item)) {
        void openThenInsert(entry.item, entry.pinKey);
        return;
      }
      const el = editableRef.current;
      if (!el) return;
      insertCapabilityAtTrigger(el, entry.item.ref);
      onClose();
      onMutate();
      el.focus();
    },
    [editableRef, opening, onClose, onMutate, onPickSkill, openThenInsert],
  );

  const handleKey = useCapabilityMenuKeys({
    open,
    selectable,
    current,
    pick,
    onClose,
    setServerExpanded,
    setActiveIdx,
  });

  return {
    tab,
    setTab: (next: CapabilityMenuTab) => {
      setManualTab(next);
      setActiveIdx(0);
    },
    query: text,
    rows,
    counts,
    selectable,
    selectIndex,
    activeIdx: current,
    setActiveIdx,
    pinned,
    togglePin,
    toolCounts,
    loadingTools: catalog.loadingTools,
    localAllowed: catalog.localToolsAllowed,
    setServerExpanded,
    pick,
    goDomain,
    handleKey,
    opening,
    openFailed,
    threadKey,
  };
}

export type CapabilityMenuHandle = ReturnType<typeof useCapabilityMenu>;
