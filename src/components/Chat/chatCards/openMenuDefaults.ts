/**
 * 「打开方式」菜单的默认项标记与「设为此类文件的默认打开方式」勾选（方案 §3.3）。
 *
 * 菜单项是显式选择，不受设置控制；这里只负责：把当前生效的默认项挪到最前并标出，
 * 以及勾选后把这次选的方式存成该扩展名的默认值。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckSquare, Square } from "../../../shared/ui/icons";
import { effectiveChoiceForPath, extOfPath } from "../../../features/open-with/openChoices";
import { saveExtDefault, useOpenWithPrefs } from "../../../features/open-with/openWithPrefs";
import {
  EXTERNAL_CHOICE_PREFIX,
  OPEN_CHOICE,
  isHandlerChoice,
  type OpenChoice,
} from "../../../features/open-with/openWithTypes";
import type { OpenMenuEntry, OpenMenuGroups } from "./openMenuTypes";

export const OPEN_ENTRY_ID = {
  BUILTIN: "builtin",
  SYSTEM: "default",
  BROWSER: "browser",
  REVEAL: "reveal",
  /** 「选择其他应用…」：弹选择框，选择框里自带「设为默认」勾选，不在这里包装。 */
  OTHER_APP: "otherApp",
  SET_DEFAULT: "setDefault",
} as const;

export const EDITOR_ENTRY_PREFIX = "editor:";

/** 文件树选择框的项（编辑器栏隐藏时，「应用内」就是预览窗，故预览窗排在前）。 */
export const CHOOSER_ENTRY_ID = {
  PEEK: "openInPeek",
  EDITOR: "openInEditor",
  SYSTEM: "openExternal",
  BROWSER: "openInBrowser",
} as const;

/** 菜单项 id → 抽象选项；不是打开方式的项（复制路径等）返回 null。 */
export function choiceOfEntryId(id: string): OpenChoice | null {
  // 已存为默认的「选择其他应用」程序：菜单项 id 就是 `handler:<token>`。
  if (isHandlerChoice(id)) return id;
  if (id.startsWith(EDITOR_ENTRY_PREFIX)) {
    return `${EXTERNAL_CHOICE_PREFIX}${id.slice(EDITOR_ENTRY_PREFIX.length)}`;
  }
  switch (id) {
    case OPEN_ENTRY_ID.BUILTIN:
    case CHOOSER_ENTRY_ID.PEEK:
    case CHOOSER_ENTRY_ID.EDITOR:
      return OPEN_CHOICE.APP;
    case OPEN_ENTRY_ID.SYSTEM:
    case CHOOSER_ENTRY_ID.SYSTEM:
      return OPEN_CHOICE.SYSTEM;
    case OPEN_ENTRY_ID.BROWSER:
    case CHOOSER_ENTRY_ID.BROWSER:
      return OPEN_CHOICE.BROWSER;
    case OPEN_ENTRY_ID.REVEAL:
      return OPEN_CHOICE.REVEAL;
    default:
      return null;
  }
}

/** 标出默认项，并把它所在的组挪到最前、它挪到组内第一位。 */
export function arrangeDefault(groups: OpenMenuGroups, defaultChoice: OpenChoice): OpenMenuGroups {
  let hit = -1;
  const marked = groups.map((group, index) => {
    const position = group.findIndex((entry) => choiceOfEntryId(entry.id) === defaultChoice);
    if (position < 0) return group;
    hit = index;
    const entry = { ...group[position], isDefault: true };
    return [entry, ...group.filter((_, i) => i !== position)];
  });
  if (hit <= 0) return marked;
  return [marked[hit], ...marked.filter((_, i) => i !== hit)];
}

/**
 * 默认项标记 + 勾选项。返回 `decorate`：给分好组的菜单标默认、给打开项包上「勾选时存默认」，
 * 并在末尾追加勾选项。文件夹与无扩展名文件不出勾选项。
 */
export function useDefaultOpenDecorator(path: string, isDirectory: boolean) {
  const { t } = useTranslation("common");
  const prefs = useOpenWithPrefs();
  const [checked, setChecked] = useState(false);
  const ext = extOfPath(path);
  const isFile = !isDirectory && path !== "";
  const canSave = isFile && ext !== "";

  const decorate = (groups: OpenMenuGroups): OpenMenuGroups => {
    if (!isFile) return groups;
    const arranged = arrangeDefault(groups, effectiveChoiceForPath(path, prefs));
    if (!canSave) return arranged;
    const wrapped = arranged.map((group) =>
      group.map((entry): OpenMenuEntry => {
        const choice = choiceOfEntryId(entry.id);
        const run = entry.run;
        if (!choice || !run || !checked) return entry;
        return {
          ...entry,
          run: async () => {
            await run();
            saveExtDefault(ext, choice);
          },
        };
      }),
    );
    const toggle: OpenMenuEntry = {
      id: OPEN_ENTRY_ID.SET_DEFAULT,
      label: t("openWith.menu.setAsDefault", { ext }),
      icon: checked ? CheckSquare : Square,
      toggle: { checked, onToggle: () => setChecked((v) => !v) },
    };
    return [...wrapped, [toggle]];
  };
  return decorate;
}
