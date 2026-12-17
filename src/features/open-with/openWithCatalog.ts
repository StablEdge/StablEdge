/**
 * 设置页「打开方式」的目录数据（纯函数）：各大类有哪些扩展名、可选哪些值、几条细则覆盖、
 * 按扩展名搜索。界面文案由设置页自己翻译。
 */
import type { ExternalEditor } from "../../generated/commands";
import {
  FILE_TYPE_REGISTRY,
  OPEN_CATEGORIES,
  fileHasTrait,
  isNonTextExt,
  openCategoryOfExt,
  type OpenCategory,
} from "../../components/editor/fileTypes";
import {
  candidatesForExt,
  type PluginEditorCandidate,
} from "../plugin-editors/pluginEditorCatalog";
import { allowedKindsForExt } from "./openChoices";
import { CHOICE_KINDS_BY_CATEGORY, type OpenChoiceKind } from "./openWithConstants";
import {
  EXTERNAL_CHOICE_PREFIX,
  OPEN_CHOICE,
  isExternalChoice,
  isHandlerChoice,
  pluginChoiceOf,
  type OpenChoice,
  type PluginChoice,
  type OpenWithPrefs,
} from "./openWithTypes";

/** 各大类的扩展名（按字母序）。 */
export function extsOfCategory(category: OpenCategory): string[] {
  const out: string[] = [];
  for (const [ext, spec] of FILE_TYPE_REGISTRY) if (spec.category === category) out.push(ext);
  return out.sort();
}

/** 大类里是否有危险扩展名（设置页提示「不提供系统打开」）。 */
export function categoryHasDangerous(category: OpenCategory): boolean {
  return extsOfCategory(category).some((ext) => fileHasTrait(ext, "dangerous"));
}

/** 外部程序能否打开该扩展名：办公软件按扩展名匹配，代码编辑器只开文本类。 */
export function editorAccepts(editor: ExternalEditor, ext: string): boolean {
  return editor.extensions.length === 0 ? !isNonTextExt(ext) : editor.extensions.includes(ext);
}

/**
 * 把选项种类展开成具体的值；`external` 展开为可用程序，`handler` 只保留当前值
 * （新选走下拉末尾的「选择其他应用…」，由设置页自己追加）。
 */
function expandKinds(
  kinds: readonly OpenChoiceKind[],
  editors: readonly ExternalEditor[],
  current: string | undefined,
): OpenChoice[] {
  const out: OpenChoice[] = [];
  for (const kind of kinds) {
    if (kind === "external") {
      for (const editor of editors) out.push(`${EXTERNAL_CHOICE_PREFIX}${editor.id}`);
      if (current && isExternalChoice(current) && !out.includes(current)) out.push(current);
    } else if (kind === "handler") {
      if (current && isHandlerChoice(current)) out.push(current);
    } else {
      out.push(kind);
    }
  }
  return out;
}

/** 大类下拉的可选值：外部程序取能打开该类任一扩展名的。 */
export function choicesForCategory(
  category: OpenCategory,
  editors: readonly ExternalEditor[],
  current?: string,
): OpenChoice[] {
  const exts = extsOfCategory(category);
  const usable = editors.filter((editor) => exts.some((ext) => editorAccepts(editor, ext)));
  return expandKinds(CHOICE_KINDS_BY_CATEGORY[category], usable, current);
}

/** 扩展名下拉的可选值（不含「跟随大类」，由界面放在第一项）。 */
export function choicesForExt(
  ext: string,
  editors: readonly ExternalEditor[],
  current?: string,
): OpenChoice[] {
  const usable = editors.filter((editor) => editorAccepts(editor, ext));
  return expandKinds(allowedKindsForExt(ext), usable, current);
}

/**
 * 合并插件编辑器候选（方案 §3.4）：只作菜单 / 提示框选项，不进 `files.openWith`，
 * 所以与 `choicesForExt` 分开返回；内置支持的扩展名同样列出（只是不自动成为默认）。
 */
export function pluginChoicesForExt(
  ext: string,
  candidates: readonly PluginEditorCandidate[],
): PluginChoice[] {
  return candidatesForExt(candidates, ext).map((item) =>
    pluginChoiceOf(item.pluginId, item.editorId),
  );
}

/** 该扩展名能否在「选择其他应用…」里选程序（脚本、可执行类不行）。 */
export function extOffersHandler(ext: string): boolean {
  return allowedKindsForExt(ext).includes("handler");
}

/** 大类列候选程序时代表该类的扩展名（第一个允许选程序的）；没有时为 null。 */
export function handlerProbeExtForCategory(category: OpenCategory): string | null {
  if (!CHOICE_KINDS_BY_CATEGORY[category].includes("handler")) return null;
  return extsOfCategory(category).find(extOffersHandler) ?? null;
}

/** 某大类下有几条扩展名细则覆盖（「跟随大类」不算）。 */
export function overrideCount(prefs: OpenWithPrefs, category: OpenCategory): number {
  return Object.entries(prefs.exts).filter(
    ([ext, setting]) => setting !== OPEN_CHOICE.INHERIT && openCategoryOfExt(ext) === category,
  ).length;
}

/** 搜索词规整：去空白、去前导点、小写。 */
export function normalizeExtQuery(query: string): string {
  return query.trim().replace(/^\.+/, "").toLowerCase();
}

/** 按扩展名过滤：返回命中的大类及其命中的扩展名；空查询返回全部。 */
export function filterCatalog(query: string): Array<{ category: OpenCategory; exts: string[] }> {
  const needle = normalizeExtQuery(query);
  return OPEN_CATEGORIES.map((category) => {
    const exts = extsOfCategory(category);
    return { category, exts: needle ? exts.filter((ext) => ext.includes(needle)) : exts };
  }).filter((entry) => !needle || entry.exts.length > 0);
}
