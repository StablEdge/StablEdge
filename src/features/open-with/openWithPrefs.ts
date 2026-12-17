/**
 * 打开方式偏好的读写（`files.openWith`，存在本机 UI 偏好里，不跨设备同步）。
 *
 * - 只存与默认值不同的项；设回默认值时删除该项。
 * - 键值带 `os`：在另一个系统上读到时，`external:` / `handler:` 项作废（程序标识不通用）。
 * - 结构版本不符或 JSON 损坏时整体回到默认，不抛错。
 */
import { useMemo } from "react";
import {
  OPEN_CATEGORIES,
  openCategoryOfExt,
  type OpenCategory,
} from "../../components/editor/fileTypes";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  defaultChoiceForExt,
  isChoiceAllowedForCategory,
  isChoiceAllowedForExt,
} from "./openChoices";
import {
  DEFAULT_CHOICE_BY_CATEGORY,
  OPEN_WITH_PREFS_VERSION,
  PREF_KEY_OPEN_WITH,
} from "./openWithConstants";
import {
  HANDLER_CHOICE_PREFIX,
  OPEN_CHOICE,
  isExternalChoice,
  isHandlerChoice,
  type HandlerChoice,
  type OpenChoice,
  type OpenSetting,
  type OpenWithPrefs,
} from "./openWithTypes";

export type OpenWithOs = "windows" | "macos" | "linux";

export function currentOs(platform: string = globalThis.navigator?.platform ?? ""): OpenWithOs {
  const lower = platform.toLowerCase();
  if (lower.startsWith("win")) return "windows";
  if (lower.includes("mac")) return "macos";
  return "linux";
}

export function emptyPrefs(os: OpenWithOs = currentOs()): OpenWithPrefs {
  return { v: OPEN_WITH_PREFS_VERSION, os, categories: {}, exts: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 本机程序标识：跨系统不通用。 */
function isMachineBound(choice: string): boolean {
  return isExternalChoice(choice) || isHandlerChoice(choice);
}

/** 解析存储值；非法项逐条丢弃，换了系统时丢掉程序标识类的项。 */
export function parseOpenWithPrefs(raw: string | undefined, os: OpenWithOs = currentOs()) {
  const prefs = emptyPrefs(os);
  if (!raw) return prefs;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return prefs;
  }
  if (!isRecord(data) || data.v !== OPEN_WITH_PREFS_VERSION) return prefs;
  const sameOs = data.os === os;
  const keep = (choice: string) => sameOs || !isMachineBound(choice);

  if (isRecord(data.categories)) {
    for (const category of OPEN_CATEGORIES) {
      const choice = data.categories[category];
      if (typeof choice !== "string" || !keep(choice)) continue;
      if (isChoiceAllowedForCategory(category, choice)) {
        prefs.categories[category] = choice as OpenChoice;
      }
    }
  }
  if (isRecord(data.exts)) {
    for (const [ext, choice] of Object.entries(data.exts)) {
      if (typeof choice !== "string" || !keep(choice)) continue;
      if (choice === OPEN_CHOICE.INHERIT || isChoiceAllowedForExt(ext, choice)) {
        prefs.exts[ext.toLowerCase()] = choice as OpenSetting;
      }
    }
  }
  if (sameOs && isRecord(data.handlerNames)) {
    const names: Record<string, string> = {};
    for (const [token, name] of Object.entries(data.handlerNames)) {
      if (typeof name === "string") names[token] = name;
    }
    prefs.handlerNames = names;
  }
  return prefs;
}

export function serializeOpenWithPrefs(prefs: OpenWithPrefs): string {
  return JSON.stringify(prefs);
}

export function readOpenWithPrefs(): OpenWithPrefs {
  return parseOpenWithPrefs(useUiPreferences.getState().values[PREF_KEY_OPEN_WITH]);
}

/** 只留仍被引用的 `handler:` 显示名；一个都不剩时去掉该字段。 */
export function pruneHandlerNames(prefs: OpenWithPrefs): OpenWithPrefs {
  const used = new Set<string>();
  for (const choice of [...Object.values(prefs.categories), ...Object.values(prefs.exts)]) {
    if (choice && isHandlerChoice(choice)) used.add(choice.slice(HANDLER_CHOICE_PREFIX.length));
  }
  const names = Object.entries(prefs.handlerNames ?? {}).filter(([token]) => used.has(token));
  const next: OpenWithPrefs = { ...prefs };
  delete next.handlerNames;
  if (names.length > 0) next.handlerNames = Object.fromEntries(names);
  return next;
}

function writeOpenWithPrefs(prefs: OpenWithPrefs): void {
  useUiPreferences
    .getState()
    .set(PREF_KEY_OPEN_WITH, serializeOpenWithPrefs(pruneHandlerNames(prefs)));
}

/** 当前偏好（随设置变化重渲）。 */
export function useOpenWithPrefs(): OpenWithPrefs {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_OPEN_WITH]);
  return useMemo(() => parseOpenWithPrefs(raw), [raw]);
}

/** 细则：设回「跟随大类」或与默认相同时删除该项。 */
export function withExtSetting(prefs: OpenWithPrefs, ext: string, setting: OpenSetting) {
  const key = ext.toLowerCase();
  const exts = { ...prefs.exts };
  const categoryChoice = prefs.categories[openCategoryOfExt(key)];
  const inherited =
    categoryChoice && isChoiceAllowedForExt(key, categoryChoice)
      ? categoryChoice
      : defaultChoiceForExt(key);
  if (setting === OPEN_CHOICE.INHERIT || setting === inherited) {
    delete exts[key];
  } else {
    exts[key] = setting;
  }
  return { ...prefs, exts };
}

/** 大类：设回默认值时删除该项。 */
export function withCategorySetting(
  prefs: OpenWithPrefs,
  category: OpenCategory,
  choice: OpenChoice,
): OpenWithPrefs {
  const categories = { ...prefs.categories };
  if (choice === DEFAULT_CHOICE_BY_CATEGORY[category]) delete categories[category];
  else categories[category] = choice;
  return { ...prefs, categories };
}

/** 「设为此类文件的默认打开方式」：存到扩展名级。不合法的选择不保存，返回是否已保存。 */
export function saveExtDefault(ext: string, choice: OpenChoice): boolean {
  if (!ext || !isChoiceAllowedForExt(ext, choice)) return false;
  writeOpenWithPrefs(withExtSetting(readOpenWithPrefs(), ext, choice));
  return true;
}

export function saveCategoryDefault(category: OpenCategory, choice: OpenChoice): boolean {
  if (!isChoiceAllowedForCategory(category, choice)) return false;
  writeOpenWithPrefs(withCategorySetting(readOpenWithPrefs(), category, choice));
  return true;
}

export function saveExtSetting(ext: string, setting: OpenSetting): boolean {
  if (setting !== OPEN_CHOICE.INHERIT && !isChoiceAllowedForExt(ext, setting)) return false;
  writeOpenWithPrefs(withExtSetting(readOpenWithPrefs(), ext, setting));
  return true;
}

/** 「选择其他应用…」存默认的目标：某个扩展名，或设置页里的某个大类。 */
export type HandlerTarget = { ext: string } | { category: OpenCategory };

/** 把选定的程序存为默认（附显示名）。不合法（如脚本类）时不保存，返回是否已保存。 */
export function saveHandlerDefault(target: HandlerTarget, token: string, name: string): boolean {
  const choice: HandlerChoice = `${HANDLER_CHOICE_PREFIX}${token}`;
  const prefs = readOpenWithPrefs();
  let next: OpenWithPrefs;
  if ("ext" in target) {
    if (!target.ext || !isChoiceAllowedForExt(target.ext, choice)) return false;
    next = withExtSetting(prefs, target.ext, choice);
  } else {
    if (!isChoiceAllowedForCategory(target.category, choice)) return false;
    next = withCategorySetting(prefs, target.category, choice);
  }
  writeOpenWithPrefs({ ...next, handlerNames: { ...next.handlerNames, [token]: name } });
  return true;
}

export function resetOpenWithPrefs(): void {
  writeOpenWithPrefs(emptyPrefs());
}
