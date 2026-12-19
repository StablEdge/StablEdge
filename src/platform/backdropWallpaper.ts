/**
 * 桌面壁纸垫底图（宿主 `commands::window_backdrop_wallpaper`）。
 *
 * 只有 Linux GNOME 真正取图：宿主读当前壁纸，长边缩到约 256px、高斯模糊后编成 JPEG Data URL；
 * Windows / macOS 恒返回 `status="not_applicable"`。返回体不含壁纸文件路径，只给摘要 `sourceKey`。
 */
import type { BackdropWallpaper } from "../generated/commands";
import { LINUX_CMD } from "./linuxCommands";
import { invokeCommand } from "./invoke";

export type { BackdropWallpaper };

export function fetchBackdropWallpaper(): Promise<BackdropWallpaper> {
  return invokeCommand<BackdropWallpaper>(LINUX_CMD.WINDOW_BACKDROP_WALLPAPER);
}
