/**
 * 发给手机的状态行（`Conversation.now`）：sidecar 的状态是 `@i18n:<key>[:<arg>…]` 引用，桌面渲染时
 * 才翻译（`localizedStatus`）。手机没有桌面的文案表，桥在发出前按桌面当前语言翻好；
 * 任何情况下都不把 `@i18n:` 原样发出去。
 */
import i18n from "i18next";
import { localizedStatus } from "../../components/Chat/chatCards/localizedStatus";
import { STATUS_I18N_PREFIX } from "../../stores/streamHandlers/streamStatus";

/** 状态文本翻成桌面当前语言；翻不出（文案表未加载等）时返回空串。 */
export function phoneStatusText(status: string | null | undefined): string {
  if (!status) return "";
  // 文案表还没初始化（只在测试里）：引用翻不出来，宁可不发。
  if (!i18n.isInitialized) return status.startsWith(STATUS_I18N_PREFIX) ? "" : status;
  const text = localizedStatus(status, i18n.getFixedT(null, "chat"));
  return text.startsWith(STATUS_I18N_PREFIX) ? "" : text;
}
