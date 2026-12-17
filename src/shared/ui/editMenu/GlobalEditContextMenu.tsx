import { useCallback, useEffect, useState } from "react";
import { CheckSquare, Clipboard, Copy, Scissors } from "../icons";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
} from "../overlay";
import { EDIT_MENU_BOUNDARY_PADDING, editShortcut } from "./constants";
import { installContextMenuGuard } from "./contextMenuGuard";
import { EditMenuItem } from "./EditMenuItem";
import {
  editMenuAvailability,
  resolveEditTarget,
  runEditCommand,
  type EditCommand,
  type EditMenuAvailability,
  type EditTarget,
} from "./editTarget";

export const GLOBAL_EDIT_MENU_TEST_ID = "global-edit-context-menu";

interface MenuState {
  x: number;
  y: number;
  target: EditTarget;
  available: EditMenuAvailability;
}

const SHORTCUT_KEYS: Record<EditCommand, string> = {
  cut: "X",
  copy: "C",
  paste: "V",
  selectAll: "A",
};

/**
 * 全局通用编辑菜单：挂在应用壳最外层一次即可。
 * 自绘过菜单的区域不受影响，其余位置只挡掉 WebView 原生菜单。
 */
export function GlobalEditContextMenu() {
  const { t } = useTranslation("common");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const close = useCallback(() => setMenu(null), []);

  useEffect(
    () =>
      installContextMenuGuard((event) => {
        const target = resolveEditTarget(event.target);
        if (!target) return;
        const clipboardReadable = Boolean(navigator.clipboard?.readText);
        setMenu({
          x: event.clientX,
          y: event.clientY,
          target,
          available: editMenuAvailability(target, clipboardReadable),
        });
      }),
    [],
  );

  if (!menu) return null;
  const run = (command: EditCommand) => () => {
    close();
    void runEditCommand(menu.target, command).catch((error: unknown) => {
      logger.warn("[editMenu] command failed", { command, error: String(error) });
    });
  };
  const item = (
    command: EditCommand,
    icon: React.ComponentType<{ size?: number }>,
    disabled: boolean,
  ) => (
    <EditMenuItem
      key={command}
      icon={icon}
      label={t(`editMenu.${command}`)}
      shortcut={editShortcut(SHORTCUT_KEYS[command])}
      disabled={disabled}
      onClick={run(command)}
    />
  );
  const { available } = menu;

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={EDIT_MENU_BOUNDARY_PADDING}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": GLOBAL_EDIT_MENU_TEST_ID }}
    >
      {available.editable && item("cut", Scissors, !available.cut)}
      {item("copy", Copy, !available.copy)}
      {available.editable && item("paste", Clipboard, !available.paste)}
      {available.editable && <div className={CONTEXT_MENU_DIVIDER_CLASS} />}
      {available.editable && item("selectAll", CheckSquare, !available.selectAll)}
    </ContextMenuShell>
  );
}
