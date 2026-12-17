/**
 * desktopAgentBackend 网关地址的推导（纯函数，不发请求）。从 `client.ts` 按职责拆出：
 * 那边只管发请求，这里只管「连哪个地址、走哪个前缀」。
 *
 * 口径与 python sidecar `app/config.py` 的 `agent_backend_url`（`_PORT_RE = /:(\d+)\/?$/`、
 * `_DESKTOP_AGENT_PORT = 5014`）严格对齐，确保前端与 sidecar 解析出同一 agent 网关地址。
 */

// desktopAgentBackend 默认端口；服务器表未显式提供 agentUrl 时，从主后端 origin 按端口派生。
const DESKTOP_AGENT_PORT = "5014";
const AGENT_PORT_RE = /:(\d+)\/?$/;
const PUBLIC_AGENT_HOSTS = new Set(["stabledge.com", "www.stabledge.com"]);

export function normalizeAgentPath(baseUrl: string, path: string): string {
  if (!path.startsWith("/api/v1/desktop/")) return path;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (PUBLIC_AGENT_HOSTS.has(host)) return path;
  } catch {
    /* fall through to direct-service prefix */
  }
  return path.replace("/api/v1/desktop/", "/api/v1/desktop-agent/");
}

/**
 * desktopAgentBackend 的 origin（不含 `/api/v1`）。优先用服务器表的 `agentUrl`；缺省时
 * 从主后端 origin 派生：有显式端口→换 5014，无端口→同源不换（生产
 * `https://stabledge.com` 经 nginx 按路径路由）。
 */
export function deriveAgentBaseUrl(configured: string | null | undefined, origin: string): string {
  if (configured) return configured.replace(/\/$/, "");

  const trimmed = origin.replace(/\/$/, "");
  if (!trimmed) return "";

  const m = AGENT_PORT_RE.exec(origin);
  if (m) {
    // m.index 指向 ":"；保留到冒号(含)后接 agent 端口，丢弃原端口与尾斜杠。
    return origin.slice(0, m.index + 1) + DESKTOP_AGENT_PORT;
  }
  return trimmed;
}
