import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppWindow,
  Eye,
  ExternalLink,
  Globe,
  LayoutGrid,
  PanelRight,
} from "../../../shared/ui/icons";
import { canPreviewInBrowser } from "../../editor/constants";
import { fileHasTrait } from "../../editor/fileTypes";
import { openHtmlInSystemBrowser } from "../../editor/htmlOpen";
import type { ExternalEditor } from "../../../generated/commands";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import { useEditorStore } from "../../../stores/editorStore";
import { openFilePeek, showEditorPane } from "../../../features/chat-peek/chatPeekStore";
import { canOpenInApp, extOfPath } from "../../../features/open-with/openChoices";
import { openWithSystem } from "../../../features/open-with/openWith";
import { supportsOtherApps } from "../../../features/open-with/openHandlers";
import { openHandlerPicker } from "../../../features/open-with/handlerPickerStore";
import { editorsForPath, loadExternalEditors } from "../../Chat/chatCards/openWithApps";
import { OpenMenuItems } from "../../Chat/chatCards/OpenMenuItems";
import {
  CHOOSER_ENTRY_ID,
  EDITOR_ENTRY_PREFIX,
  OPEN_ENTRY_ID,
  useDefaultOpenDecorator,
} from "../../Chat/chatCards/openMenuDefaults";
import type { OpenMenuEntry } from "../../Chat/chatCards/openMenuTypes";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { APP_ICON_URL, usePathIcon } from "../../../features/app-open/appIcons";
import {
  browserBrandIconHtml,
  editorBrandIconHtml,
  editorBrandIconSrc,
} from "../../../features/app-open/appBrandIcons";
import { useSystemBrowser } from "../../../features/app-open/systemBrowser";
import { usePluginEditorMenuEntries } from "../../../features/plugin-editors/usePluginEditorMenuEntries";

const OPEN_MENU_ICON_SIZE = 14;
const PLACEHOLDER_ID = "externalPlaceholder";

/**
 * 编辑器栏隐藏时左键文件弹出的打开方式：临时预览窗、内置编辑器（亮起编辑器栏）、
 * 系统默认程序，以及本机探测到的、匹配该文件类型的外部程序。
 * 当前默认打开方式排第一并标「默认」，末尾可勾选「设为此类文件的默认打开方式」。
 */
export function FileOpenChooser({
  path,
  anchor,
  remote,
  onClose,
}: {
  path: string;
  anchor: { x: number; y: number };
  remote: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("workspace");
  const { t: tc } = useTranslation("chat");
  const { t: te } = useTranslation("editor");
  const { t: tcm } = useTranslation("common");
  const [editors, setEditors] = useState<ExternalEditor[] | null>(remote ? [] : null);
  const pathIcon = usePathIcon(remote ? null : path);
  const browser = useSystemBrowser();
  const decorate = useDefaultOpenDecorator(path, false);
  const pluginOpen = usePluginEditorMenuEntries(path, { remote });

  useEffect(() => {
    if (remote) return;
    let alive = true;
    loadExternalEditors()
      .then((all) => alive && setEditors(editorsForPath(all, path, false)))
      .catch(() => alive && setEditors([]));
    return () => {
      alive = false;
    };
  }, [path, remote]);

  const inApp: OpenMenuEntry[] = canOpenInApp(path)
    ? [
        {
          id: CHOOSER_ENTRY_ID.PEEK,
          label: t("files.open.peek"),
          icon: Eye,
          iconSrc: APP_ICON_URL,
          run: () => openFilePeek(path),
        },
        {
          id: CHOOSER_ENTRY_ID.EDITOR,
          label: t("files.open.editor"),
          icon: PanelRight,
          iconSrc: APP_ICON_URL,
          run: () => {
            showEditorPane();
            return useEditorStore.getState().openFile(path);
          },
        },
      ]
    : [];

  const system: OpenMenuEntry[] = [];
  if (!remote && !fileHasTrait(extOfPath(path), "dangerous")) {
    system.push({
      id: CHOOSER_ENTRY_ID.SYSTEM,
      label: t("files.menu.openExternal"),
      icon: AppWindow,
      iconSrc: pathIcon ?? undefined,
      run: () => openWithSystem(path),
    });
    if (supportsOtherApps()) {
      system.push({
        id: OPEN_ENTRY_ID.OTHER_APP,
        label: tcm("openWith.menu.otherApp"),
        icon: LayoutGrid,
        run: () => openHandlerPicker({ mode: "open", path }),
      });
    }
  }
  if (!remote && canPreviewInBrowser(path)) {
    system.push({
      id: CHOOSER_ENTRY_ID.BROWSER,
      label: te("browser.openHtmlExternal"),
      icon: Globe,
      iconHtml: browserBrandIconHtml(browser?.id),
      iconSrc: browser?.icon ?? undefined,
      run: () => openHtmlInSystemBrowser(path),
    });
  }

  const external: OpenMenuEntry[] = remote
    ? []
    : editors === null || editors.length === 0
      ? [
          {
            id: PLACEHOLDER_ID,
            label: tc(editors === null ? "tool.findingExternalEditors" : "tool.noExternalEditors"),
            icon: ExternalLink,
            placeholder: true,
          },
        ]
      : editors.map((editor) => ({
          id: `${EDITOR_ENTRY_PREFIX}${editor.id}`,
          label: editor.name,
          icon: ExternalLink,
          iconHtml: editorBrandIconHtml(editor.id),
          iconSrc: editorBrandIconSrc(editor.id) ?? editor.icon ?? undefined,
          run: () =>
            invokeCmd(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, { editorId: editor.id, path, line: null }),
        }));

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      className="z-50 min-w-60"
    >
      <OpenMenuItems
        groups={decorate([inApp, pluginOpen, system, external])}
        close={onClose}
        itemClassName={contextMenuItemClass()}
        dividerClassName={CONTEXT_MENU_DIVIDER_CLASS}
        iconSize={OPEN_MENU_ICON_SIZE}
        menuItemRole
      />
    </ContextMenuShell>
  );
}
