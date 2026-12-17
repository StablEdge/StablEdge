import { BACKDROP_STYLE_ATTR, type BackdropStyle } from "../../shared/theme/backdropStyle";

/** `<html>` 上主题相关属性的最小写入面；测试可传假对象。 */
export interface ThemeRoot {
  classList: Pick<DOMTokenList, "add" | "remove">;
  dataset: DOMStringMap;
  setAttribute: (name: string, value: string) => void;
}

/** 把 App 明暗写到 `<html>`：`light|dark` class 与 `data-theme`。 */
export function applyDocumentTheme(
  isDark: boolean,
  root: Pick<ThemeRoot, "classList" | "dataset"> = document.documentElement,
): void {
  root.classList.remove("light", "dark");
  root.classList.add(isDark ? "dark" : "light");
  root.dataset.theme = isDark ? "dark" : "light";
}

/**
 * 写 `<html data-backdrop-style>`（「窗口背景」生效档位）。Windows 与 macOS 都写；岛形态
 * 不受它影响：index.css 的档位规则都带 `:not([data-app-form="island"])`，胶囊保持 0.88 + 磨砂，
 * 宿主侧岛也不看档位。属性一直挂着，出岛时不必重写。
 */
export function applyBackdropStyle(
  style: BackdropStyle,
  root: Pick<ThemeRoot, "setAttribute"> = document.documentElement,
): void {
  root.setAttribute(BACKDROP_STYLE_ATTR, style);
}
