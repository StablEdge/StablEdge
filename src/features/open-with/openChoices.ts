/**
 * 选项合法性与「生效值」计算：细则 → 大类 → 默认值，每一层都要先过合法性检查。
 */
import { extOf } from "../../components/editor/fileKind";
import {
  fileHasTrait,
  fileTypeOfExt,
  isWebPlayableVideoExt,
  openCategoryOfExt,
  type OpenCategory,
} from "../../components/editor/fileTypes";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";
import { isThemePackagePath } from "../../platform/themePackageDrop";
import {
  CHOICE_KINDS_BY_CATEGORY,
  DANGEROUS_EXCLUDED_KINDS,
  DEFAULT_CHOICE_BY_CATEGORY,
  MEDIA_CATEGORY,
  type OpenChoiceKind,
} from "./openWithConstants";
import {
  EXTERNAL_CHOICE_PREFIX,
  HANDLER_CHOICE_PREFIX,
  OPEN_CHOICE,
  isExternalChoice,
  isHandlerChoice,
  type OpenChoice,
  type OpenWithPrefs,
} from "./openWithTypes";

/** 路径最后一段的扩展名（小写、不含点）。 */
export const extOfPath = extOf;

export function choiceKind(choice: string): OpenChoiceKind | null {
  if (isExternalChoice(choice))
    return choice.length > EXTERNAL_CHOICE_PREFIX.length ? "external" : null;
  if (isHandlerChoice(choice))
    return choice.length > HANDLER_CHOICE_PREFIX.length ? "handler" : null;
  switch (choice) {
    case OPEN_CHOICE.APP:
    case OPEN_CHOICE.SYSTEM:
    case OPEN_CHOICE.BROWSER:
    case OPEN_CHOICE.REVEAL:
      return choice;
    default:
      return null;
  }
}

/** 可在应用内的媒体查看器里打开的视频（判定见 `isWebPlayableVideoExt`）。 */
export const isInAppVideoExt = isWebPlayableVideoExt;

/** 某扩展名允许的选项种类；危险扩展名去掉系统打开；媒体类只有可播视频能选应用内。 */
export function allowedKindsForExt(ext: string): readonly OpenChoiceKind[] {
  const category = openCategoryOfExt(ext);
  let kinds = CHOICE_KINDS_BY_CATEGORY[category];
  if (category === MEDIA_CATEGORY && !isInAppVideoExt(ext)) {
    kinds = kinds.filter((kind) => kind !== OPEN_CHOICE.APP);
  }
  if (!fileHasTrait(ext, "dangerous")) return kinds;
  return kinds.filter((kind) => !DANGEROUS_EXCLUDED_KINDS.has(kind));
}

export function isChoiceAllowedForExt(ext: string, choice: string): choice is OpenChoice {
  const kind = choiceKind(choice);
  return kind !== null && allowedKindsForExt(ext).includes(kind);
}

export function isChoiceAllowedForCategory(category: OpenCategory, choice: string): boolean {
  const kind = choiceKind(choice);
  return kind !== null && CHOICE_KINDS_BY_CATEGORY[category].includes(kind);
}

/** 扩展名在没有任何设置时的默认值（大类默认对该扩展名不合法时取第一个合法项）。 */
export function defaultChoiceForExt(ext: string): OpenChoice {
  // 网页可播的视频默认在应用内的媒体查看器里看（Q5），其余媒体仍交系统。
  const preferred = isInAppVideoExt(ext)
    ? OPEN_CHOICE.APP
    : DEFAULT_CHOICE_BY_CATEGORY[openCategoryOfExt(ext)];
  if (isChoiceAllowedForExt(ext, preferred)) return preferred;
  return (allowedKindsForExt(ext)[0] ?? OPEN_CHOICE.REVEAL) as OpenChoice;
}

/** 生效值：细则 → 大类 → 默认，任何一层不合法都跳过。 */
export function effectiveChoiceForExt(ext: string, prefs: OpenWithPrefs): OpenChoice {
  const own = prefs.exts[ext];
  if (own && isChoiceAllowedForExt(ext, own)) return own;
  const category = prefs.categories[openCategoryOfExt(ext)];
  if (category && isChoiceAllowedForExt(ext, category)) return category;
  return defaultChoiceForExt(ext);
}

export function effectiveChoiceForPath(path: string, prefs: OpenWithPrefs): OpenChoice {
  return effectiveChoiceForExt(extOfPath(path), prefs);
}

/**
 * 应用内是否真的能打开（`none` 只会显示不支持提示；插件包走安装审阅、主题包走导入审阅，
 * 都不进编辑器）。
 */
export function canOpenInApp(path: string): boolean {
  if (isPluginPackagePath(path) || isThemePackagePath(path)) return false;
  return fileTypeOfExt(extOfPath(path))?.inApp !== "none";
}
