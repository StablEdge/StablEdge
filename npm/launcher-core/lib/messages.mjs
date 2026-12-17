/**
 * Every user-facing sentence of the launcher core, in Chinese and English. The launcher does
 * not use the app's i18n. Sentences that belong to one download source live in that source's
 * own `messages.mjs` (lib/sources/<kind>/messages.mjs) and are merged in with `extra`; no
 * other launcher file may contain Chinese text.
 *
 * Each error says what to do next. Placeholders look like `{name}`. `{command}`, `{package}`
 * and `{product}` are filled from the package's own config (package-info.mjs::brandParams),
 * so the same sentences serve every product.
 */

export const LANG_ZH = "zh";
export const LANG_EN = "en";
const ZH_PREFIX = "zh";
const PLACEHOLDER = /\{(\w+)\}/g;

const ZH = Object.freeze({
  unsupportedPlatform:
    "暂不支持该平台（{platform}-{arch}）。npm 安装目前只支持 Windows x64，其他平台请到 {product} 的下载页获取压缩包。",
  linuxPending:
    "暂不支持 Linux（{platform}-{arch}）：npm 安装的 Linux 版还没上线，请先到 {product} 的下载页获取终端版压缩包。",
  placeholderVersion:
    "这是未发布的开发包（版本号 {version}），无法下载终端版。请安装正式版：npm i -g {package}",
  packageIncomplete: "启动器缺少文件 {file}，安装不完整。请重新安装：npm i -g {package}",
  cacheRootUnavailable:
    "找不到缓存目录（环境变量 {variable} 未设置）。请在正常登录的用户会话里运行，或手动设置 {variable}。",
  proxyUnsupported:
    "代理地址 {proxy} 不受支持：只支持 http:// 开头的代理。请修改 HTTPS_PROXY 后重试。",
  proxyFailed:
    "通过代理连接失败（{detail}）。请检查 HTTPS_PROXY 的地址、端口和账号是否正确，或把下载地址加入 NO_PROXY。",
  downloadHttp: "下载失败（HTTP {status}）。请重新运行；一直失败请运行 {command} --npm-repair。",
  downloadExpired: "下载链接已过期（HTTP {status}）。请重新运行，会自动换一个新链接。",
  downloadFailed: "下载中断（{detail}）。请检查网络和代理设置 HTTPS_PROXY 后重新运行。",
  sizeMismatch:
    "下载的文件大小不对（应为 {expected} 字节，实际 {actual} 字节），已删除。请重新运行；一直失败请运行 {command} --npm-repair。",
  hashMismatch:
    "下载的文件校验失败（sha256 不一致），已删除。请重新运行；一直失败请运行 {command} --npm-repair。",
  extractFailed:
    "解压失败（{detail}）。请确认系统自带的 {tool} 可用（Windows 10 1803 及以上自带），然后运行 {command} --npm-repair。",
  payloadMissing: "压缩包里找不到 {file}，已删除。请运行 {command} --npm-repair 重新下载。",
  signatureInvalid:
    "{file} 的数字签名无效（{status}），文件可能被篡改，已删除且没有运行。请运行 {command} --npm-repair；一直失败请到 {product} 的反馈渠道报告。",
  signerMismatch:
    "{file} 的签名者（{subject}）不是这个包认可的发布者，已删除且没有运行。请运行 {command} --npm-repair；一直失败请到 {product} 的反馈渠道报告。",
  signatureCheckFailed:
    "无法检查 {file} 的数字签名（{detail}），已删除且没有运行。请确认 Windows PowerShell 可用，然后运行 {command} --npm-repair。",
  signatureSkipped: "警告：这是未签名的开发包，已跳过数字签名校验。正式版不会出现这条提示。",
  lockBusy:
    "另一个 {command} 正在安装 {version}，等待超时。请稍后重试；确认没有别的安装在进行时，运行 {command} --npm-repair。",
  waitingForLock: "另一个 {command} 正在安装 {version}，等它完成…",
  cacheRemoveFailed:
    "删不掉缓存目录 {dir}（{detail}）。请先关掉正在运行的 stabledge-tui，然后重试。",
  installFailed:
    "安装到缓存目录失败（{detail}）。请检查磁盘空间和 {dir} 的写权限，然后运行 {command} --npm-repair。",
  launchFailed: "启动 {file} 失败（{detail}）。请运行 {command} --npm-repair 重新安装。",
  unexpected:
    "启动器出错（{detail}）。请运行 {command} --npm-repair；一直失败请到 {product} 的反馈渠道报告。",
  nodeTooOld: "需要 Node.js {required} 或更高版本（当前 {current}）。请升级 Node.js 后重试。",
  downloading: "首次运行：正在下载 {product} 终端版 {version}（{size}）…",
  downloadingNoSize: "首次运行：正在下载 {product} 终端版 {version}…",
  progress: "已下载 {percent}%",
  extracting: "正在解压…",
  verifying: "正在校验数字签名…",
  installed: "已安装到 {dir}",
  repairing: "正在删除 {version} 的缓存并重新下载…",
  helpTitle: "{command}（npm 启动器）自己的命令；其他参数原样交给终端版：",
  helpRepair: "删掉当前版本的缓存并重新下载",
  helpWhere: "打印缓存目录",
  helpHelp: "显示这段说明",
  guiSameCommand:
    "提示：{product} 图形版也带 {command}（{path}），两者用法相同；用 {command} --version 看当前用的是哪个。",
});

const EN = Object.freeze({
  unsupportedPlatform:
    "This platform is not supported yet ({platform}-{arch}). The npm package currently supports Windows x64 only; get the archive for other platforms from the {product} download page.",
  linuxPending:
    "Linux is not supported yet ({platform}-{arch}): the npm install for Linux has not shipped. Please get the terminal archive from the {product} download page for now.",
  placeholderVersion:
    "This is an unreleased development package (version {version}) and cannot download the runtime. Install the published one: npm i -g {package}",
  packageIncomplete:
    "The launcher is missing {file}; the installation is incomplete. Reinstall it: npm i -g {package}",
  cacheRootUnavailable:
    "Cannot locate the cache directory ({variable} is not set). Run from a normal user session or set {variable}.",
  proxyUnsupported:
    "Unsupported proxy {proxy}: only http:// proxies are supported. Fix HTTPS_PROXY and retry.",
  proxyFailed:
    "Connecting through the proxy failed ({detail}). Check the host, port and credentials in HTTPS_PROXY, or add the download host to NO_PROXY.",
  downloadHttp:
    "Download failed (HTTP {status}). Run again; if it keeps failing, run {command} --npm-repair.",
  downloadExpired: "The download link expired (HTTP {status}). Run again to get a fresh link.",
  downloadFailed:
    "Download interrupted ({detail}). Check your network and the HTTPS_PROXY setting, then run again.",
  sizeMismatch:
    "The downloaded file has the wrong size (expected {expected} bytes, got {actual}) and was deleted. Run again; if it keeps failing, run {command} --npm-repair.",
  hashMismatch:
    "The downloaded file failed verification (sha256 mismatch) and was deleted. Run again; if it keeps failing, run {command} --npm-repair.",
  extractFailed:
    "Extraction failed ({detail}). Make sure the built-in {tool} works (Windows 10 1803 or later), then run {command} --npm-repair.",
  payloadMissing:
    "{file} is missing from the archive; the files were deleted. Run {command} --npm-repair to download again.",
  signatureInvalid:
    "The digital signature of {file} is not valid ({status}); the file may have been tampered with. It was deleted and not run. Run {command} --npm-repair; if it keeps failing, report it through the {product} feedback channel.",
  signerMismatch:
    "{file} is signed by {subject}, which is not the publisher this package trusts. It was deleted and not run. Run {command} --npm-repair; if it keeps failing, report it through the {product} feedback channel.",
  signatureCheckFailed:
    "Cannot check the digital signature of {file} ({detail}); the files were deleted and not run. Make sure Windows PowerShell works, then run {command} --npm-repair.",
  signatureSkipped:
    "Warning: this is an unsigned development package; signature verification was skipped. Release builds never show this.",
  lockBusy:
    "Another {command} is installing {version} and did not finish in time. Retry later; if no other install is running, run {command} --npm-repair.",
  waitingForLock: "Another {command} is installing {version}; waiting for it…",
  cacheRemoveFailed:
    "Cannot delete the cache directory {dir} ({detail}). Close any running stabledge-tui and retry.",
  installFailed:
    "Installing into the cache failed ({detail}). Check free disk space and write access to {dir}, then run {command} --npm-repair.",
  launchFailed: "Failed to start {file} ({detail}). Run {command} --npm-repair to reinstall.",
  unexpected:
    "The launcher failed ({detail}). Run {command} --npm-repair; if it keeps failing, report it through the {product} feedback channel.",
  nodeTooOld:
    "Node.js {required} or later is required (found {current}). Upgrade Node.js and retry.",
  downloading: "First run: downloading {product} terminal edition {version} ({size})…",
  downloadingNoSize: "First run: downloading {product} terminal edition {version}…",
  progress: "Downloaded {percent}%",
  extracting: "Extracting…",
  verifying: "Verifying digital signatures…",
  installed: "Installed to {dir}",
  repairing: "Deleting the cache of {version} and downloading again…",
  helpTitle:
    "Commands of the {command} npm launcher; any other arguments go to the terminal edition:",
  helpRepair: "delete the cache of the current version and download it again",
  helpWhere: "print the cache directory",
  helpHelp: "show this help",
  guiSameCommand:
    "Note: the {product} desktop app also provides {command} ({path}); both work the same way. Run {command} --version to see which one is in use.",
});

export const MESSAGES = Object.freeze({ [LANG_ZH]: ZH, [LANG_EN]: EN });

/**
 * Pick the language: LC_ALL, then LANG, then (Windows only) the Intl locale. The first
 * non-empty value decides; anything starting with "zh" means Chinese.
 * @param {{ env: Record<string, string | undefined>, platform: string, intlLocale?: string }} input
 */
export function pickLanguage({ env, platform, intlLocale }) {
  const candidates = [env.LC_ALL, env.LANG];
  if (platform === "win32") candidates.push(intlLocale);
  const first = candidates.find((value) => typeof value === "string" && value.trim() !== "");
  return first && first.trim().toLowerCase().startsWith(ZH_PREFIX) ? LANG_ZH : LANG_EN;
}

/** Locale reported by the JS runtime; empty when Intl is unavailable. */
export function runtimeLocale() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale ?? "";
  } catch {
    return "";
  }
}

/** Fill `{name}` placeholders; unknown placeholders stay visible to ease debugging. */
export function format(template, params = {}) {
  return template.replace(PLACEHOLDER, (whole, name) =>
    params[name] === undefined ? whole : String(params[name]),
  );
}

/**
 * Translator for one language; falls back to English, then to the key itself.
 * @param {string} language
 * @param {{ extra?: Record<string, Record<string, string>>, brand?: Record<string, string> }}
 *   [options] `extra`: a source's own tables by language (same shape as MESSAGES);
 *   `brand`: placeholder defaults (`command`, `package`, `product`); call params win
 */
export function createTranslator(language, { extra = {}, brand = {} } = {}) {
  const table = { ...EN, ...(extra[LANG_EN] ?? {}), ...(MESSAGES[language] ?? {}) };
  Object.assign(table, extra[language] ?? {});
  return (key, params) => format(table[key] ?? key, { ...brand, ...params });
}
