/**
 * 超长消息转存：正文超过阈值时把全文写进当前对话的 `in/` 目录（与拖入附件同一落点，
 * Agent 可读、随对话删除），发给模型的只是首尾片段 + 文件标签。气泡与本地记录仍是原文；
 * 模型版本存进 user segment 的 `metadata.modelContent`，后续轮次拼历史也用它。
 */
import { i18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { AccountScopeToken } from "../../platform/accountScope";
import type { SendMessageOptions } from "../../entities/chat/types";

export const LONG_TEXT_THRESHOLD = 10_000;
export const LONG_TEXT_EDGE = 200;

/** 按 Unicode 字符计数，不按 UTF-16 码元：emoji、生僻字不应被算成两个字。 */
export function countChars(text: string): number {
  return Array.from(text).length;
}

export function needsLongTextOffload(content: string): boolean {
  return countChars(content) > LONG_TEXT_THRESHOLD;
}

export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function buildLongTextModelContent(
  content: string,
  file: { id: string; name: string; path: string },
): string {
  const chars = Array.from(content);
  const head = chars.slice(0, LONG_TEXT_EDGE).join("");
  const tail = chars.slice(-LONG_TEXT_EDGE).join("");
  const t = (key: string, options?: Record<string, unknown>) =>
    i18n.t(`longText.${key}`, { ns: "chat", ...options });
  return [
    t("notice", { count: chars.length }),
    `<file:${file.id}|${file.name}|${file.path}>`,
    "",
    t("head", { count: LONG_TEXT_EDGE }),
    head,
    "",
    t("omitted"),
    "",
    t("tail", { count: LONG_TEXT_EDGE }),
    tail,
  ].join("\n");
}

export async function offloadLongText(
  threadId: string,
  content: string,
  scopeToken: AccountScopeToken,
): Promise<string> {
  const record = await invokeCmd(CMD.CHAT_ATTACHMENT_SAVE_PASTE, {
    base64Data: utf8Base64(content),
    fileName: `long-text-${Date.now()}.txt`,
    threadId,
    scopeToken,
  });
  return buildLongTextModelContent(content, {
    id: record.id,
    name: record.stored_name,
    path: record.stored_path,
  });
}

/**
 * 把已经发出过的一轮原样再发一次（Q-86 错误条重试）：那一轮发出去的 `content` 已是转存后的
 * 模型正文，直接当作模型版本交回发送路径，就不会再转存一次。模型版本只在发送路径里设置，
 * 界面层（错误条重试登记）不直接读写它。
 */
export function resendAsSent(options: SendMessageOptions): SendMessageOptions {
  return { ...options, modelContent: options.content };
}

/**
 * 与 {@link resendAsSent} 相反：去掉本次发送路径填好的模型版本，按原文重新走一遍转存判定
 * （Q-286-3「未发出」条记下的重发参数）。界面层不直接读写模型版本。
 */
export function withoutModelVersion<T extends Pick<SendMessageOptions, "modelContent">>(
  options: T,
): Omit<T, "modelContent"> {
  const { modelContent: _modelContent, ...rest } = options;
  return rest;
}
