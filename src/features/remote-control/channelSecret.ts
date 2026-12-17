import type { ChannelEntry } from "./channelCatalog";

/** Webhook 接收地址只收这两种协议：连接器按它直接发 HTTP 请求。 */
export const WEBHOOK_ALLOWED_PROTOCOLS: readonly string[] = ["http:", "https:"];

/**
 * Webhook 接收地址的前端预检：仅 http / https、必须有主机、不含空白。
 * 只为让输入框当场变红、保存按钮当场变灰；连不连得上仍以「测试连接」为准。
 */
export function isValidWebhookUrl(raw: string): boolean {
  if (!raw || /\s/.test(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return WEBHOOK_ALLOWED_PROTOCOLS.includes(parsed.protocol) && parsed.hostname.length > 0;
}

type SecretEntry = Pick<ChannelEntry, "secretIsUrl"> | undefined;

/** 凭据填了但格式不对（目前只有地址型凭据会判错）：输入框标红、写出原因。 */
export function channelSecretInvalid(entry: SecretEntry, secret: string): boolean {
  if (!entry?.secretIsUrl || secret.length === 0) return false;
  return !isValidWebhookUrl(secret);
}

/** 凭据可以交上去了：非空，且地址型凭据要是合格的地址。 */
export function channelSecretReady(entry: SecretEntry, secret: string): boolean {
  if (secret.trim().length === 0) return false;
  return !channelSecretInvalid(entry, secret);
}
