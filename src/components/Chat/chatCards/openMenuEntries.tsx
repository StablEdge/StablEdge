/**
 * "打开方式"菜单项的单一来源：↗ 下拉、工具卡右键、对话区通用右键都从这里取，
 * 保证任何入口能做的事一致，只是外观（下拉 / 右键面板）各自渲染。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AppWindow,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  LayoutGrid,
  PanelRight,
} from "../../../shared/ui/icons";
import { canPreviewInBrowser } from "../../editor/constants";
import { fileHasTrait } from "../../editor/fileTypes";
import {
  canOpenInApp,
  effectiveChoiceForPath,
  extOfPath,
} from "../../../features/open-with/openChoices";
import { openWithHandlerToken } from "../../../features/open-with/openWith";
import { useOpenWithPrefs } from "../../../features/open-with/openWithPrefs";
import { HANDLER_CHOICE_PREFIX, isHandlerChoice } from "../../../features/open-with/openWithTypes";
import { supportsOtherApps } from "../../../features/open-with/openHandlers";
import { openHandlerPicker } from "../../../features/open-with/handlerPickerStore";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { isMacOS } from "../../../platform/os";
import { openExternal } from "../../../platform/shell";
import type { ExternalEditor } from "../../../generated/commands";
import { openChatUrlInEditor } from "../../../features/chat-peek/openFromChat";
import { useSystemBrowser } from "../../../features/app-open/systemBrowser";
import { usePluginEditorMenuEntries } from "../../../features/plugin-editors/usePluginEditorMenuEntries";
import { APP_ICON_URL, usePathIcon } from "../../../features/app-open/appIcons";
import {
  browserBrandIconHtml,
  editorBrandIconHtml,
  editorBrandIconSrc,
} from "../../../features/app-open/appBrandIcons";
import { editorsForPath, loadExternalEditors } from "./openWithApps";
import { OPEN_ENTRY_ID, EDITOR_ENTRY_PREFIX, useDefaultOpenDecorator } from "./openMenuDefaults";
import type { OpenMenuEntry, OpenMenuGroups } from "./openMenuTypes";

export type { OpenMenuEntry, OpenMenuGroups } from "./openMenuTypes";

/** 系统类动作的替换实现（产物走 `agent_output_*` 命令，不直接拿路径开）。 */
export type FileOpenHandlers = {
  system?: () => unknown;
  reveal?: () => unknown;
  browser?: () => unknown;
  external?: (editor: ExternalEditor) => unknown;
};

export type FileOpenOptions = {
  /** 绝对路径；产物在解析出真实路径前可为空串。 */
  path: string;
  isDirectory?: boolean;
  /** 省略时不展示「内置编辑器」；应用内打不开的类型也不展示。 */
  onOpenBuiltin?: () => unknown;
  /** 代码编辑器要跳到的行（1-based）。 */
  resolveLine?: () => Promise<number | null>;
  /** 判断类型用的文件名（默认取 `path`）。 */
  typeName?: string;
  handlers?: FileOpenHandlers;
  /** 是否带「复制路径」（产物菜单有自己的一组）。 */
  withMisc?: boolean;
  /** 调用方自己的菜单组，排在打开方式之前 / 之后（勾选项始终在最末）。 */
  before?: OpenMenuGroups;
  after?: OpenMenuGroups;
};

/** 文件 / 文件夹的打开方式；`load` 在菜单打开时调用以探测外部编辑器。 */
export function useFileOpenEntries({
  path,
  isDirectory = false,
  onOpenBuiltin,
  resolveLine,
  typeName = path,
  handlers = {},
  withMisc = true,
  before = [],
  after = [],
}: FileOpenOptions): { groups: OpenMenuGroups; load: () => void } {
  const { t } = useTranslation("chat");
  const { t: te } = useTranslation("editor");
  const { t: tc } = useTranslation("common");
  const [editors, setEditors] = useState<ExternalEditor[] | null>(null);
  const pathIcon = usePathIcon(path || null);
  const browser = useSystemBrowser();
  const decorate = useDefaultOpenDecorator(typeName, isDirectory);
  const prefs = useOpenWithPrefs();
  const ext = extOfPath(typeName);
  const dangerous = !isDirectory && fileHasTrait(ext, "dangerous");
  // 产物菜单传了 system 替换实现（路径不可直接打开），不提供插件项。
  const pluginOpen = usePluginEditorMenuEntries(path, {
    isDirectory,
    typeName,
    remote: handlers.system !== undefined,
  });

  const load = () => {
    setEditors(null);
    loadExternalEditors()
      .then((all) => setEditors(editorsForPath(all, typeName, isDirectory)))
      .catch(() => setEditors([]));
  };

  // 按「应用内 / 系统 / 外部编辑器 / 杂项」分组，而不是把应用内与系统程序挤在一组。
  const appOpen: OpenMenuEntry[] = [];
  if (onOpenBuiltin && !isDirectory && canOpenInApp(typeName)) {
    appOpen.push({
      id: OPEN_ENTRY_ID.BUILTIN,
      label: t("tool.openInBuiltinEditor"),
      icon: PanelRight,
      iconSrc: APP_ICON_URL,
      run: onOpenBuiltin,
    });
  }

  const systemOpen: OpenMenuEntry[] = [];
  // 脚本与可执行文件系统打开会直接运行，宿主也会拦截，菜单里不提供。
  if (!dangerous) {
    systemOpen.push({
      id: OPEN_ENTRY_ID.SYSTEM,
      label: t(
        isDirectory
          ? isMacOS()
            ? "tool.openFolderMac"
            : "tool.openFolder"
          : "tool.openWithDefaultApp",
      ),
      icon: AppWindow,
      iconSrc: pathIcon ?? undefined,
      run: handlers.system ?? (() => invokeCmd(CMD.FS_OPEN_PATH, { path })),
    });
    // 「选择其他应用…」：只对本机文件（远程路径宿主会拒绝，选择框里提示）。
    // 已存为默认的程序单列一项，由 `decorate` 标「默认」并排到最前。
    const saved = path !== "" ? effectiveChoiceForPath(typeName, prefs) : null;
    if (!isDirectory && saved && isHandlerChoice(saved)) {
      const token = saved.slice(HANDLER_CHOICE_PREFIX.length);
      systemOpen.push({
        id: saved,
        label: prefs.handlerNames?.[token] ?? tc("openWith.menu.otherApp"),
        icon: AppWindow,
        run: () => openWithHandlerToken(path, token),
      });
    }
    if (!isDirectory && path !== "" && supportsOtherApps()) {
      systemOpen.push({
        id: OPEN_ENTRY_ID.OTHER_APP,
        label: tc("openWith.menu.otherApp"),
        icon: LayoutGrid,
        run: () => openHandlerPicker({ mode: "open", path }),
      });
    }
  }
  if (!isDirectory && canPreviewInBrowser(typeName)) {
    systemOpen.push({
      id: OPEN_ENTRY_ID.BROWSER,
      label: te("browser.openHtmlExternal"),
      icon: Globe,
      iconHtml: browserBrandIconHtml(browser?.id),
      iconSrc: browser?.icon ?? undefined,
      run: handlers.browser ?? (() => invokeCmd(CMD.FS_OPEN_IN_BROWSER, { path })),
    });
  }
  systemOpen.push({
    id: OPEN_ENTRY_ID.REVEAL,
    label: t("tool.revealInFolder"),
    icon: FolderOpen,
    run: handlers.reveal ?? (() => invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path })),
  });

  const misc: OpenMenuEntry[] = withMisc
    ? [
        {
          id: "copyPath",
          label: t("tool.copyPath"),
          icon: Copy,
          run: () => navigator.clipboard.writeText(path),
        },
      ]
    : [];

  const external: OpenMenuEntry[] =
    editors === null
      ? [
          {
            id: "finding",
            label: t("tool.findingExternalEditors"),
            icon: ExternalLink,
            placeholder: true,
          },
        ]
      : editors.length === 0
        ? [
            {
              id: "none",
              label: t("tool.noExternalEditors"),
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
            run: handlers.external
              ? () => handlers.external?.(editor)
              : async () => {
                  const line =
                    editor.extensions.length === 0 && resolveLine ? await resolveLine() : null;
                  await invokeCmd(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, {
                    editorId: editor.id,
                    path,
                    line,
                  });
                },
          }));

  return {
    groups: decorate([...before, appOpen, pluginOpen, systemOpen, external, misc, ...after]),
    load,
  };
}

/** 网址的打开方式：内置浏览器 / 系统浏览器（真实图标 + 产品名）/ 复制链接。 */
export function useLinkOpenEntries(href: string): OpenMenuGroups {
  const { t } = useTranslation("chat");
  const browser = useSystemBrowser();
  return [
    [
      {
        id: "builtinBrowser",
        label: t("link.openInBuiltinBrowser"),
        icon: PanelRight,
        run: () => openChatUrlInEditor(href),
      },
      {
        id: "systemBrowser",
        label: browser
          ? t("link.openInNamedBrowser", { name: browser.name })
          : t("link.openInSystemBrowser"),
        icon: AppWindow,
        iconSrc: browser?.icon ?? undefined,
        run: () => openExternal(href),
      },
      {
        id: "copyLink",
        label: t("link.copyLink"),
        icon: Copy,
        run: () => navigator.clipboard.writeText(href),
      },
    ],
  ];
}
