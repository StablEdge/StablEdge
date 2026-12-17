/**
 * 渠道错误 → 一句人话 + 一段「复制详情」（接入 v3 第 1 步）。
 *
 * 以前三处各查一张表：设置页先查 `channelErrorKey`、再查 `CHANNEL_ERROR_LABEL_KEYS`、最后
 * `channelErrorText`；向导只查第一张，查不到就把宿主的英文原文直接摆出来。这里把三张表按同一
 * 顺序收成一个入口，界面上只给人话；原始码和宿主原文只进「复制详情」，排障时照样拿得到。
 */
import type { TFunction } from "i18next";
import { CommandError } from "../../platform/invoke";
import { CHANNEL_ERROR_LABEL_KEYS } from "./channelErrorLabel";
import { channelErrorKey } from "./channelErrors";
import { channelErrorText } from "./channelErrorText";

const KB_NS = "kb";
export const CHANNEL_ERROR_UNKNOWN_KEY = "channel.errorHuman.unknown";

export interface ChannelFailure {
  /** 错误码；不是宿主命令错误（如网络层异常）时为 `null`。 */
  code: string | null;
  /** 宿主或异常的原文，只进复制详情。 */
  message: string;
}

export function channelFailureOf(reason: unknown): ChannelFailure {
  if (CommandError.is(reason)) return { code: reason.code, message: reason.message };
  return { code: null, message: reason instanceof Error ? reason.message : String(reason) };
}

/**
 * 码 → 人话。没登记的码原样显示（与 `channelErrorText` 同一取舍：码本身就是排障线索，
 * 换成一句「未知错误」反而什么都查不到）；没有码时给一句通用说明，原文进复制详情。
 * `t` 需绑在 `kb` 命名空间上（`channelErrorText` 不带 ns）。
 */
export function channelErrorHuman(code: string | null | undefined, t: TFunction): string {
  if (!code) return t(CHANNEL_ERROR_UNKNOWN_KEY, { ns: KB_NS });
  const key = channelErrorKey(code) ?? CHANNEL_ERROR_LABEL_KEYS[code];
  return key ? t(key, { ns: KB_NS }) : channelErrorText(t, code);
}

/** 复制详情：第一行是码，第二行是原文；两者都没有时为空串。 */
export function channelFailureDetail(failure: ChannelFailure): string {
  return [failure.code, failure.message].filter((part) => part && part.length > 0).join("\n");
}
