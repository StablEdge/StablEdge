/**
 * 发给插件面板的 `--se-*` 变量（经已有的 `host.theme_changed` 通道带 `vars`）。
 *
 * 颜色、圆角、字体、字号跟随主题；背景图不发（插件里不铺主题背景）。只发和官方默认不同的
 * 那些：在插件面板同款容器里放一个探针，各读一次「带主题样式」与「暂时停用主题样式」的
 * 计算值，相同的不发，插件自带的默认表照旧生效。
 */
import { PLUGIN_THEME_HOST_TOKEN, type PluginThemeVariable } from "../../../generated/pluginTheme";

export type PluginThemeVars = Partial<Record<PluginThemeVariable, string>>;

const FONT_SANS_VAR: PluginThemeVariable = "--se-font-sans";
const FONT_SIZE_VAR_PREFIX = "--se-fs-";

/** 插件面板容器的标记，与 `PluginWorkspacePane` 一致（部分 token 在面板里有局部取值）。 */
function createProbe(doc: Document): { probe: HTMLElement; dispose: () => void } {
  const pane = doc.createElement("div");
  pane.className = "workspace-pane";
  pane.dataset.workspacePaneKind = "plugin";
  pane.setAttribute("aria-hidden", "true");
  pane.style.position = "fixed";
  pane.style.visibility = "hidden";
  pane.style.pointerEvents = "none";
  pane.style.inset = "0";
  const probe = doc.createElement("div");
  pane.appendChild(probe);
  doc.body.appendChild(pane);
  return { probe, dispose: () => pane.remove() };
}

function readAll(probe: HTMLElement): Record<string, string> {
  const style = getComputedStyle(probe);
  const out: Record<string, string> = {};
  for (const [variable, hostToken] of Object.entries(PLUGIN_THEME_HOST_TOKEN)) {
    out[variable] = style.getPropertyValue(hostToken).trim();
  }
  return out;
}

export interface PluginVarsInput {
  /** 主题 token 样式节点；没有主题时为 null。 */
  styleElement: HTMLStyleElement | null;
  /** 界面字体栈前缀（主题字体），没有时为空串。 */
  fontPrefix: string;
  /** 是否带了字号偏移（字号变量写在根元素行内样式，停用样式表读不出差别）。 */
  typeOffsetApplied: boolean;
}

export function readPluginThemeVars(
  { styleElement, fontPrefix, typeOffsetApplied }: PluginVarsInput,
  doc: Document = document,
): PluginThemeVars {
  if (!styleElement && !fontPrefix && !typeOffsetApplied) return {};
  const { probe, dispose } = createProbe(doc);
  try {
    const themed = readAll(probe);
    let baseline: Record<string, string> = {};
    if (styleElement) {
      const sheet = styleElement.sheet;
      if (sheet) sheet.disabled = true;
      try {
        baseline = readAll(probe);
      } finally {
        if (sheet) sheet.disabled = false;
      }
    }
    const vars: PluginThemeVars = {};
    for (const [variable, value] of Object.entries(themed) as [PluginThemeVariable, string][]) {
      if (!value) continue;
      const changedByTokens = !!styleElement && baseline[variable] !== value;
      const isFontSize = variable.startsWith(FONT_SIZE_VAR_PREFIX);
      if (changedByTokens || (typeOffsetApplied && isFontSize)) vars[variable] = value;
    }
    if (fontPrefix) {
      const base = themed[FONT_SANS_VAR] || "sans-serif";
      vars[FONT_SANS_VAR] = `${fontPrefix}${base}`;
    }
    return vars;
  } finally {
    dispose();
  }
}

export function samePluginVars(a: PluginThemeVars, b: PluginThemeVars): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((key) => a[key as PluginThemeVariable] === b[key as PluginThemeVariable]);
}
