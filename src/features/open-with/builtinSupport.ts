/**
 * 插件编辑器分支专用的「内置是否支持」口径（方案 §3.4）。
 *
 * 「内置不支持」= 扩展名没登记在 `FILE_TYPE_REGISTRY`，或登记为不能在应用内打开（`inApp: none`）。
 * 与 `canOpenInApp` 不同：后者把未登记的扩展名当文本，插件最常见的目标格式（.drawio 等）
 * 会被判成「内置支持」。这里只服务插件分支，不改 `canOpenInApp` 与其它调用方。
 */
import { fileTypeOfExt } from "../../components/editor/fileTypes";

export function isBuiltinSupportedExt(ext: string): boolean {
  const spec = fileTypeOfExt(ext);
  return spec !== undefined && spec.inApp !== "none";
}

/**
 * 可交给插件分支判断的扩展名；没有扩展名、或点开头的文件（`.env`、`.gitignore`）返回 null，
 * 这类文件一律走原逻辑，不进插件提示。
 */
export function pluginRoutableExt(path: string): string | null {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}
