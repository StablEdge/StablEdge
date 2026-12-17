/**
 * 等待时限浮层的纯文本工具。单独成文件：TimeoutHintPopover.tsx 只导出组件，
 * 否则 Fast Refresh 失效（react-refresh/only-export-components）。
 */

/** 浮层文字拼成一句，给 `aria-description` 用。 */
export function joinHintLines(lines: readonly string[]): string {
  return lines.join(" ");
}
