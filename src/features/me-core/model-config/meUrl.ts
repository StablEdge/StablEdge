const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** 只用于显示「本机」小字；登记信任的地址一律取自核心，界面不推断。 */
export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 本机地址的端口（「本机 · 11434」）；不是本机或没写端口时为 null。 */
export function loopbackPort(url: string | null | undefined): string | null {
  if (!url || !isLoopbackUrl(url)) return null;
  return new URL(url).port || null;
}
