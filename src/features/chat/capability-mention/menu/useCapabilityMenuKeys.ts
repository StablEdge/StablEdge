/**
 * 「/」菜单的键盘导航（照稿第 1 节）：↑↓ 在可选行之间移动；Enter / Tab 选中（没有可选行时
 * 不拦，回车照常发送）；Esc 关闭；当前行是可用的 MCP 服务器时 → 展开工具，← 在工具行或已展开
 * 的服务器行上收起并回到服务器行；其余情况 ← → 照常移动光标。
 */
import { useCallback, type KeyboardEvent } from "react";
import {
  isCapabilityMenuEntryUsable,
  type CapabilityMenuSelectableRow,
} from "./capabilityMenuRows";

export function clampIdx(idx: number, length: number): number {
  return length === 0 ? 0 : Math.min(Math.max(idx, 0), length - 1);
}

export interface UseCapabilityMenuKeysParams {
  open: boolean;
  selectable: CapabilityMenuSelectableRow[];
  /** 当前选中行在可选行里的下标（已夹在两端）。 */
  current: number;
  pick: (row: CapabilityMenuSelectableRow | undefined) => void;
  onClose: () => void;
  setServerExpanded: (serverId: string, next: boolean) => void;
  setActiveIdx: (idx: number) => void;
}

/** 返回输入框上的按键处理：返回是否已处理（已处理的同时 preventDefault）。 */
export function useCapabilityMenuKeys({
  open,
  selectable,
  current,
  pick,
  onClose,
  setServerExpanded,
  setActiveIdx,
}: UseCapabilityMenuKeysParams) {
  return useCallback(
    (event: KeyboardEvent<HTMLElement>): boolean => {
      if (!open) return false;
      const row = selectable[current];
      const consume = () => {
        event.preventDefault();
        return true;
      };
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp": {
          if (selectable.length === 0) return false;
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActiveIdx(clampIdx(current + step, selectable.length));
          return consume();
        }
        case "Enter":
        case "Tab":
          if (selectable.length === 0) return false;
          pick(row);
          return consume();
        case "Escape":
          onClose();
          return consume();
        case "ArrowRight": {
          if (row?.type !== "item" || row.entry.kind !== "mcp") return false;
          const serverId = row.entry.item?.serverId;
          if (!serverId || !isCapabilityMenuEntryUsable(row.entry)) return false;
          setServerExpanded(serverId, true);
          return consume();
        }
        case "ArrowLeft": {
          if (row?.type === "tool" && row.server.item?.serverId) {
            setServerExpanded(row.server.item.serverId, false);
            setActiveIdx(selectable.findIndex((r) => r.type === "item" && r.entry === row.server));
            return consume();
          }
          if (row?.type === "item" && row.expanded && row.entry.item?.serverId) {
            setServerExpanded(row.entry.item.serverId, false);
            return consume();
          }
          return false;
        }
        default:
          return false;
      }
    },
    [open, selectable, current, pick, onClose, setServerExpanded, setActiveIdx],
  );
}
