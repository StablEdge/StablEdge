/**
 * 「安装能力」入口的文件判定：一个按钮同时收技能与插件，由文件自己说明它是什么。
 *
 * 判定不靠猜后缀：技能压缩包与插件包都可以是 `.zip`，唯一可靠的区分是包里有没有
 * `plugin.json`。所以先让宿主按插件包解析，再按**错误码**决定是否改走技能：
 *
 * - `PLUGIN_MANIFEST_INVALID`：zip 里没有 `plugin.json`（或清单畸形/超限）；
 * - `PLUGIN_PACKAGE_UNREADABLE`：连 zip 都不是。
 *
 * 只有这两个码代表"这不是插件包"。签名无效、哈希不符、平台/版本不支持、发布者不受
 * 信任等码都意味着**它确实是插件包、只是被拒了**——这时绝不能悄悄改走技能安装，否则
 * 用户拿到的是一句莫名其妙的"这不是技能"，真正的原因（比如签名坏了）被吞掉。
 *
 * 不开放插件的系统（`platform/hostPlugins.ts`）上这个入口只收技能：选文件时不列 `.seplugin`，
 * 也不让宿主按插件包解析。
 */
import type { PluginManifest } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { hostHasPlugins } from "../../platform/hostPlugins";
import { CommandError } from "../../platform/invoke";
import { previewPluginPackage } from "../../platform/pluginWorkspace";
import { PLUGIN_PACKAGE_EXTENSION } from "../plugin-file-open/pluginPackagePath";

// 后缀定义在纯判定模块里（编辑器类型判定也要用，不能连带引入宿主调用），这里照旧导出。
export { PLUGIN_PACKAGE_EXTENSION };
export const ABILITY_ARCHIVE_EXTENSIONS = ["zip", PLUGIN_PACKAGE_EXTENSION];

/** 「安装能力」选文件时列出的后缀：不开放插件的系统上去掉插件包后缀；`plugins` 不传按本机判定。 */
export function abilityArchiveExtensions(plugins: boolean = hostHasPlugins()): string[] {
  return ABILITY_ARCHIVE_EXTENSIONS.filter(
    (extension) => plugins || extension !== PLUGIN_PACKAGE_EXTENSION,
  );
}

const NOT_A_PLUGIN_PACKAGE_CODES: readonly string[] = [
  ERROR_CODE.PLUGIN_MANIFEST_INVALID,
  ERROR_CODE.PLUGIN_PACKAGE_UNREADABLE,
];

export type AbilityInstallRoute =
  | { target: "plugin"; path: string; manifest: PluginManifest }
  | { target: "skill"; path: string };

/** 取小写扩展名；无扩展名返回空串（`.gitignore` 这类隐藏文件不算扩展名）。 */
export function abilityFileExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function isNotAPluginPackage(reason: unknown): boolean {
  return CommandError.is(reason) && NOT_A_PLUGIN_PACKAGE_CODES.includes(reason.code);
}

/**
 * 判定用户选中的文件该走哪条安装链路。
 *
 * 插件命中时连同清单一起返回，调用方不必再解析一次。
 *
 * @throws 文件是插件包但宿主拒绝时原样抛出宿主错误（`CommandError`，带错误码）。
 */
export async function routeAbilityInstall(path: string): Promise<AbilityInstallRoute> {
  if (!hostHasPlugins()) return { target: "skill", path };
  const extension = abilityFileExtension(path);
  // `.seplugin` 是插件包专属后缀：用户已经声明了意图，解析失败就该报插件的错，
  // 而不是拿去试技能安装。
  const declaredPlugin = extension === PLUGIN_PACKAGE_EXTENSION;
  if (!declaredPlugin && extension !== "zip") return { target: "skill", path };

  try {
    return { target: "plugin", path, manifest: await previewPluginPackage(path) };
  } catch (reason) {
    if (declaredPlugin || !isNotAPluginPackage(reason)) throw reason;
    return { target: "skill", path };
  }
}
