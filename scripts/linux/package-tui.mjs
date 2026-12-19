/**
 * 终端版客户端（/usr/bin/<包名>-tui）、命令行小程序（/usr/bin/stabledge）和纯终端宿主（/usr/bin/<包名>-host）
 * 进包的规则，纯逻辑：编完当场查（build-tui-client.mjs）和包检查（package-io.mjs）用的是同一套。
 * 两个客户端按「纯客户端」查（不链图形库、大小在上限以内）；宿主里有整个智能体内核，不限大小，只查不链图形库
 *（它是不开 gui feature 编的主 crate，链了就说明 feature 没关干净）。
 *
 * 为什么单独查它：仓库里有两个叫 stabledge-tui 的程序。tui/ 里的纯客户端只连宿主；主 crate 里的那个把整个宿主
 * 内嵌进来（给 Windows 用），和主程序一样要链 GTK、WebKitGTK。打包工具会把主 crate 的可执行文件自己放进
 * /usr/bin（11-25 用假工程在打包工具 2.10.1 上试过：主 crate 那个没挡住时，deb 里是配置指定的纯客户端，rpm 里是
 * 主 crate 那个，两个包不一样）。名字一样、都答得出版本，只有看它链了什么、有多大才分得开。
 */
import { BYTES_PER_MIB } from "./runtimes-constants.mjs";
import { formatMiB } from "./runtimes-core.mjs";

/**
 * 图形界面的库：GTK、GDK、WebKitGTK 和它的 JavaScript 引擎。纯客户端点名要了其中任何一个，就不是纯客户端。
 * 只看程序自己点名要的库（动态表里的 NEEDED），所以写库名的开头就够。装好的 0.4.5-1 的主程序点名要 19 个库，
 * 这四样都在其中：libgtk-3、libgdk-3、libwebkit2gtk-4.1、libjavascriptcoregtk-4.1（11-25 用 readelf -d 看的）。
 * libgdk_pixbuf（读图片的库）不算在内。
 */
export const GUI_LIBRARY_PATTERN = /^lib(gtk-|gdk-|webkit|javascriptcoregtk)/;
/**
 * 纯客户端的大小上限。11-25 在 staging 的出包镜像里按发布档编出来的纯客户端（没去符号）是 7902112 字节
 * （约 7.5 MiB）；装好的 0.4.5-1 的主程序是 197176304 字节（约 188 MiB）；主 crate 里带内嵌宿主的那个同名程序在
 * Linux 上有多大没量过。这条线取量到的大小的两倍左右，客户端正常长一些不会碰线；带宿主的那个会不会碰线不知道，
 * 拦它靠的是上面那条库名的规则。
 */
export const MAX_TUI_CLIENT_BYTES = 16 * BYTES_PER_MIB;

/** libraries 里属于图形界面的那几个。 */
export function guiLibraries(libraries) {
  return libraries.filter((name) => GUI_LIBRARY_PATTERN.test(name));
}

/**
 * program 是给人看的名字或路径；bytes 是文件大小；libraries 是它点名要的库（package-elf.mjs 的 neededLibraries）。
 * 返回不合格项的文字列表，空的就是合格。
 */
export function tuiClientProblems(program, { bytes, libraries }) {
  const problems = [];
  const gui = guiLibraries(libraries);
  if (gui.length > 0) {
    problems.push(
      `${program} 链了图形界面的库（${gui.join("、")}）：这不是纯客户端，多半是主 crate 里带内嵌宿主的那个同名程序`,
    );
  }
  if (bytes > MAX_TUI_CLIENT_BYTES) {
    problems.push(
      `${program} 有 ${formatMiB(bytes)}，超过纯客户端的上限 ${formatMiB(MAX_TUI_CLIENT_BYTES)}`,
    );
  }
  return problems;
}

/** 纯终端宿主的不合格项：只看它点名要的库里有没有图形界面的。 */
export function hostProblems(program, { libraries }) {
  const gui = guiLibraries(libraries);
  return gui.length > 0
    ? [`${program} 链了图形界面的库（${gui.join("、")}）：纯终端宿主编进了 gui feature`]
    : [];
}
