/**
 * 插件包（`.seplugin`）的路径判定。纯函数、不依赖宿主，编辑器类型判定与打开路由都能直接引用。
 *
 * 插件包是二进制 zip：编辑器解析不了，任何「打开」入口遇到它都该交给安装审阅，
 * 见 `openPluginPackage.ts`。
 */

/** 插件包专属后缀（小写、不含点）。 */
export const PLUGIN_PACKAGE_EXTENSION = "seplugin";

const PATH_SEPARATOR_RE = /[\\/]/;
const EXTENSION_DOT = ".";

/**
 * 路径最后一段是否为插件包：后缀不区分大小写。
 * `.seplugin` 这类点开头的文件名、以分隔符结尾的目录路径都不算。
 */
export function isPluginPackagePath(path: string): boolean {
  const name = path.split(PATH_SEPARATOR_RE).pop() ?? "";
  const dot = name.lastIndexOf(EXTENSION_DOT);
  return dot > 0 && name.slice(dot + 1).toLowerCase() === PLUGIN_PACKAGE_EXTENSION;
}
