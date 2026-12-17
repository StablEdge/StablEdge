/**
 * 远程 MCP（Streamable HTTP / 旧 HTTP+SSE，设计 §8.3）前端常量。取值与宿主
 * `src-tauri/src/mcp/constants_text.rs` / `constants_remote.rs` 一致；改动时两端同步。
 */
export const IMPORT_KEY_STABLEDGE = "stabledge";
export const SE_FIELD_NO_SYSTEM_PROXY = "noSystemProxy";
export const SE_FIELD_ALLOW_PRIVATE_NETWORK = "allowPrivateNetwork";
export const AUTHORIZATION_HEADER = "Authorization";
export const BEARER_SCHEME_PREFIX = "Bearer ";
/** 请求头密钥在钥匙串里的对外键前缀（`header:<小写头名>`）。 */
export const HEADER_SECRET_KEY_PREFIX = "header:";

/** 远程确认卡风险项（宿主 `DANGER_REMOTE_*`）。 */
export const REMOTE_DANGER_KINDS = [
  "remote_http_loopback",
  "remote_private_network",
  "remote_non_443_port",
  "remote_no_system_proxy",
  "remote_url_query",
  "remote_proxy_dns_unfiltered",
  "remote_client_cert",
] as const;
