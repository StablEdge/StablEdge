/**
 * 文件树右键菜单的「打开方式」组：本机外部编辑器 + 插件编辑器候选 + 用内置编辑器打开。
 *
 * 文件树右键（`FileContextMenu`）与对话 / 产物卡片的「打开方式」菜单（`openMenuEntries`）是两个
 * 入口；`OpenWithHost` 只挂全局弹框，不是菜单入口。插件候选两边共用
 * `usePluginEditorMenuEntries`（同一份 `openWithCatalog` / 候选缓存），所以右键就能在插件与内置之间切换。
 */
import { useEffect, useState } from "react";
import { FileCode2, type LucideIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { editorBrandIconHtml, editorBrandIconSrc } from "../app-open/appBrandIcons";
import type { ExternalEditor } from "../../generated/commands";
import { editorsForPath, loadExternalEditors } from "../../components/Chat/chatCards/openWithApps";
import { usePluginEditorMenuEntries } from "../plugin-editors/usePluginEditorMenuEntries";
import { openInBuiltinEditor } from "../plugin-editors/openPluginEditor";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";

export const TREE_OPEN_BUILTIN_ID = "openBuiltin";
const EXTERNAL_ENTRY_PREFIX = "openWith:";

export interface TreeOpenWithEntry {
  id: string;
  label: string;
  icon?: LucideIcon;
  iconHtml?: string | null;
  iconSrc?: string;
  run: () => void;
}

export interface TreeOpenWithTarget {
  path: string;
  kind: "file" | "dir" | "empty";
}

/** `enabled` 为假（多选、远程、空白处）时返回空组。 */
export function useFileTreeOpenWithEntries(
  target: TreeOpenWithTarget,
  enabled: boolean,
  onOpenInEditor: (editorId: string, path: string) => void,
): TreeOpenWithEntry[] {
  const { t } = useTranslation("workspace");
  const { t: tc } = useTranslation("common");
  const [editors, setEditors] = useState<ExternalEditor[]>([]);
  const { path, kind } = target;
  useEffect(() => {
    setEditors([]);
    if (!enabled || kind === "empty") return;
    let alive = true;
    loadExternalEditors()
      .then((all) => {
        if (alive) setEditors(editorsForPath(all, path, kind !== "file"));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled, kind, path]);
  const plugins = usePluginEditorMenuEntries(enabled && kind === "file" ? path : "");
  if (!enabled) return [];
  const external = editors.map((editor) => ({
    id: `${EXTERNAL_ENTRY_PREFIX}${editor.id}`,
    label: t("files.menu.openInApp", { name: editor.name }),
    iconHtml: editorBrandIconHtml(editor.id),
    iconSrc: editorBrandIconSrc(editor.id) ?? editor.icon ?? undefined,
    run: () => onOpenInEditor(editor.id, path),
  }));
  const pluginItems = plugins.map((entry) => ({
    id: entry.id,
    label: entry.label,
    icon: entry.icon,
    run: () => void entry.run?.(),
  }));
  // 有插件候选才给「用内置编辑器打开」：它的用途是从插件切回内置。
  // 插件包（`.seplugin`）不进编辑器，不给这一项。
  const builtin =
    pluginItems.length > 0 && !isPluginPackagePath(path)
      ? [
          {
            id: TREE_OPEN_BUILTIN_ID,
            label: tc("pluginEditor.menu.openBuiltin"),
            icon: FileCode2,
            run: () => openInBuiltinEditor(path),
          },
        ]
      : [];
  return [...external, ...pluginItems, ...builtin];
}
