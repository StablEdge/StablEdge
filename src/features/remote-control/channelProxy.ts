/**
 * 账号出站代理（`ConnectorAccountConfig.proxy_url`）的前端预检。
 *
 * 权威校验在宿主（`src-tauri/src/channel/proxy_url.rs`，失败码 `CHANNEL_PROXY_URL_INVALID`）；
 * 这里只为让输入框当场变红，规则与宿主同口径：仅 http / https / socks5、必须有主机、
 * 不得带用户名密码（凭据只能进钥匙串）。空串表示跟随系统代理。
 */
export const PROXY_ALLOWED_PROTOCOLS: readonly string[] = ["http:", "https:", "socks5:"];
export const PROXY_URL_MAX_CHARS = 512;

export function isValidProxyUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (value.length > PROXY_URL_MAX_CHARS) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    PROXY_ALLOWED_PROTOCOLS.includes(parsed.protocol) &&
    parsed.hostname.length > 0 &&
    !parsed.username &&
    !parsed.password
  );
}

/** 写进账号配置的值：空白折叠为 `null`（跟随系统）。 */
export function proxyUrlForConfig(raw: string): string | null {
  const value = raw.trim();
  return value ? value : null;
}
