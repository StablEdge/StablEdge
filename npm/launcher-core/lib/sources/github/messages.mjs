/**
 * Sentences of the GitHub Release download source, merged into the core translator with
 * `createTranslator(language, { extra: MESSAGES })`. Same rules as lib/messages.mjs.
 */
import { LANG_EN, LANG_ZH } from "../../messages.mjs";

const ZH = Object.freeze({
  releaseMissing:
    "{product} 的 GitHub 发行页上还没有 {version} 版（找不到 {file}）。请稍后重试，或运行 npm update -g {package} 换到最新版。",
  releaseHttp:
    "从 GitHub 获取 {file} 失败（HTTP {status}）。请稍后重试；一直失败请到 {product} 的反馈渠道报告。",
  releaseUnreachable:
    "网络不通：连不上 GitHub（{detail}）。请检查网络；需要代理时设置 HTTPS_PROXY（不走代理的地址写进 NO_PROXY）后重试。",
  sumsMissingEntry:
    "{version} 版的校验清单 {sums} 里没有 {file}，已停止，没有下载。请稍后重试；一直失败请到 {product} 的反馈渠道报告。",
  sumsDuplicate:
    "{version} 版的校验清单 {sums} 里有重复的文件名，已停止，没有下载。请稍后重试；一直失败请到 {product} 的反馈渠道报告。",
});

const EN = Object.freeze({
  releaseMissing:
    "Version {version} is not on the {product} GitHub releases page yet ({file} not found). Retry later, or run npm update -g {package} to get the latest launcher.",
  releaseHttp:
    "Fetching {file} from GitHub failed (HTTP {status}). Retry later; if it keeps failing, report it through the {product} feedback channel.",
  releaseUnreachable:
    "Network unreachable: cannot reach GitHub ({detail}). Check your network; if you need a proxy, set HTTPS_PROXY (hosts that bypass it go to NO_PROXY) and retry.",
  sumsMissingEntry:
    "The checksum list {sums} of version {version} does not list {file}; stopped without downloading. Retry later; if it keeps failing, report it through the {product} feedback channel.",
  sumsDuplicate:
    "The checksum list {sums} of version {version} lists a file name more than once; stopped without downloading. Retry later; if it keeps failing, report it through the {product} feedback channel.",
});

export const MESSAGES = Object.freeze({ [LANG_ZH]: ZH, [LANG_EN]: EN });
