import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ExternalEditor } from "../../../../generated/commands";
import type { OpenCategory } from "../../../../components/editor/fileTypes";
import { loadExternalEditors } from "../../../../components/Chat/chatCards/openWithApps";
import { effectiveChoiceForExt } from "../../../open-with/openChoices";
import {
  choicesForCategory,
  choicesForExt,
  extOffersHandler,
  handlerProbeExtForCategory,
} from "../../../open-with/openWithCatalog";
import { supportsOtherApps } from "../../../open-with/openHandlers";
import { DEFAULT_CHOICE_BY_CATEGORY } from "../../../open-with/openWithConstants";
import {
  EXTERNAL_CHOICE_PREFIX,
  HANDLER_CHOICE_PREFIX,
  OPEN_CHOICE,
  isExternalChoice,
  isHandlerChoice,
  type OpenChoice,
  type OpenSetting,
  type OpenWithPrefs,
} from "../../../open-with/openWithTypes";
import type { SettingsOption } from "../../ui/SettingsRows";

/** 本机已装的外部程序（设置页打开时探测一次；失败按没有处理）。 */
export function useExternalEditors(): readonly ExternalEditor[] {
  const [editors, setEditors] = useState<readonly ExternalEditor[]>([]);
  useEffect(() => {
    let alive = true;
    loadExternalEditors()
      .then((list) => alive && setEditors(list))
      .catch(() => alive && setEditors([]));
    return () => {
      alive = false;
    };
  }, []);
  return editors;
}

/** 下拉末尾「选择其他应用…」的哨兵值：选中时不保存，改为弹选择框。 */
export const PICK_OTHER_APP = "pickOtherApp";
export type CategoryValue = OpenChoice | typeof PICK_OTHER_APP;
export type ExtValue = OpenSetting | typeof PICK_OTHER_APP;

/** 大类与扩展名下拉的选项与文案。 */
export function useOpenWithOptions(prefs: OpenWithPrefs, editors: readonly ExternalEditor[]) {
  const { t } = useTranslation("settings");

  const label = (choice: OpenChoice): string => {
    if (isExternalChoice(choice)) {
      const id = choice.slice(EXTERNAL_CHOICE_PREFIX.length);
      return (
        editors.find((editor) => editor.id === id)?.name ?? t("openWith.choice.unknownApp", { id })
      );
    }
    if (isHandlerChoice(choice)) {
      const token = choice.slice(HANDLER_CHOICE_PREFIX.length);
      return prefs.handlerNames?.[token] ?? t("openWith.choice.unknownApp", { id: token });
    }
    return t(`openWith.choice.${choice}`);
  };

  const categoryValue = (category: OpenCategory): OpenChoice =>
    prefs.categories[category] ?? DEFAULT_CHOICE_BY_CATEGORY[category];

  const pickOther = { value: PICK_OTHER_APP, label: t("openWith.choice.pickOther") } as const;
  const otherApps = supportsOtherApps();

  const categoryOptions = (category: OpenCategory): Array<SettingsOption<CategoryValue>> => {
    const fallback = DEFAULT_CHOICE_BY_CATEGORY[category];
    const options: Array<SettingsOption<CategoryValue>> = choicesForCategory(
      category,
      editors,
      prefs.categories[category],
    ).map((value) => ({
      value,
      label: label(value),
      badge: value === fallback ? t("openWith.choice.defaultBadge") : undefined,
    }));
    if (otherApps && handlerProbeExtForCategory(category)) options.push(pickOther);
    return options;
  };

  const extValue = (ext: string): OpenSetting => prefs.exts[ext] ?? OPEN_CHOICE.INHERIT;

  const extOptions = (ext: string): Array<SettingsOption<ExtValue>> => {
    const inherited = effectiveChoiceForExt(ext, { ...prefs, exts: {} });
    const own = prefs.exts[ext];
    const options: Array<SettingsOption<ExtValue>> = [
      {
        value: OPEN_CHOICE.INHERIT,
        label: t("openWith.choice.inherit", { label: label(inherited) }),
      },
      ...choicesForExt(ext, editors, own).map((value) => ({ value, label: label(value) })),
    ];
    if (otherApps && extOffersHandler(ext)) options.push(pickOther);
    return options;
  };

  return { categoryValue, categoryOptions, extValue, extOptions };
}
