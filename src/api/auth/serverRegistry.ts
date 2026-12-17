/**
 * StablEdge Me：服务器注册表的空实现。
 *
 * 个人版没有账号后端，不内置任何服务器：注册表为空，探活不发请求，也不读写缓存。
 * me 档构建由 vite 别名把 `./serverRegistry` 换成本文件；开源导出时本文件按
 * `export/me-strip.list` 的 [replace] 换掉 `serverRegistry.ts`。导出的接口与团队版一致。
 */

export const AUTO_ROUTE_RETRY_DELAYS_MS = [] as const;

export interface ServerEntry {
  id: string;
  label: string;
  urls: string[];
  agentUrl?: string;
  webUrl?: string;
}

export interface ActiveServer {
  id: string;
  label: string;
  baseUrl: string;
  agentUrl?: string;
  webUrl?: string;
}

export function listServerEntries(): ServerEntry[] {
  return [];
}

export function getActiveServer(): ActiveServer | null {
  return null;
}

export function fallbackServer(): ActiveServer | null {
  return null;
}

export async function autoRoute(): Promise<ActiveServer | null> {
  return null;
}

export async function routeServerOnce(): Promise<ActiveServer | null> {
  return null;
}
