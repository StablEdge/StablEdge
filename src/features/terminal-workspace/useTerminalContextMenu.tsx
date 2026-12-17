import { useCallback, useState, type MouseEvent, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { Clipboard, Copy, Eraser, TextSelect } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { copyTextToClipboard } from "../../components/Layout/projectFiles/fileActions";
import {
  TabContextMenu,
  type TabMenuAnchor,
  type TabMenuEntry,
} from "../../shared/ui/TabContextMenu";

type TerminalMenuState = TabMenuAnchor & { hasSelection: boolean };

/**
 * 终端内容区右键菜单，与编辑区 / 对话区共用 `TabContextMenu` 的外观。
 * 粘贴走 `term.paste`：它经 `onData` 写回 PTY，并按 shell 的 bracketed paste 模式包裹，
 * 与键盘粘贴行为一致；不直接调 TERMINAL_WRITE，避免多行粘贴被逐行执行。
 */
export function useTerminalContextMenu(termRef: RefObject<Terminal | null>) {
  const { t } = useTranslation("editor");
  const [menu, setMenu] = useState<TerminalMenuState | null>(null);
  const close = useCallback(() => setMenu(null), []);

  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const term = termRef.current;
      if (!term) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu({ x: event.clientX, y: event.clientY, hasSelection: term.hasSelection() });
    },
    [termRef],
  );

  const withTerm = (action: (term: Terminal) => void | Promise<void>) => () => {
    const term = termRef.current;
    if (!term) return;
    void Promise.resolve(action(term))
      .catch(() => undefined)
      .finally(() => term.focus());
  };

  const entries: TabMenuEntry[] = menu
    ? [
        {
          key: "copy",
          label: t("terminal.menu.copy"),
          icon: <Copy size={14} />,
          disabled: !menu.hasSelection,
          onSelect: withTerm((term) => copyTextToClipboard(term.getSelection())),
        },
        {
          key: "paste",
          label: t("terminal.menu.paste"),
          icon: <Clipboard size={14} />,
          disabled: !navigator.clipboard?.readText,
          onSelect: withTerm(async (term) => {
            const text = await navigator.clipboard.readText();
            if (text) term.paste(text);
          }),
        },
        {
          key: "selectAll",
          label: t("terminal.menu.selectAll"),
          icon: <TextSelect size={14} />,
          onSelect: withTerm((term) => term.selectAll()),
        },
        "divider",
        {
          key: "clear",
          label: t("terminal.menu.clear"),
          icon: <Eraser size={14} />,
          onSelect: withTerm((term) => term.clear()),
        },
      ]
    : [];

  const menuElement = (
    <TabContextMenu
      anchor={menu}
      entries={entries}
      onClose={close}
      testId="terminal-context-menu"
    />
  );

  return { onContextMenu, menuElement };
}
