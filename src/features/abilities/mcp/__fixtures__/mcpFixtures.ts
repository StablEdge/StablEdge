/** MCP 前端测试共用的宿主返回样本。只给测试用，不进运行代码。 */
import type {
  McpServerDetail,
  McpServerSummary,
  McpTrustCard,
} from "../../../../generated/commands";

export function summary(overrides: Partial<McpServerSummary> = {}): McpServerSummary {
  return {
    id: "srv-fs",
    name: "fs",
    scope: "account",
    transport: "stdio",
    enabled: true,
    status: "ready",
    policyRule: null,
    tier: "unrestricted",
    toolCount: 3,
    newToolCount: 0,
    changedToolCount: 0,
    description: "本地文件",
    protocolHint: null,
    lastError: null,
    ...overrides,
  };
}

export function trustCard(overrides: Partial<McpTrustCard> = {}): McpTrustCard {
  return {
    transport: "stdio",
    tier: "unrestricted",
    resolvedCommand: "C:\\node\\npx.cmd",
    args: ["-y", "@modelcontextprotocol/server-filesystem@1.0.0", "D:\\work"],
    cwd: null,
    envNames: ["API_TOKEN"],
    url: null,
    headerNames: [],
    noSystemProxy: false,
    allowPrivateNetwork: false,
    dangers: [],
    warningKey: "mcp.trust.warning.local",
    fingerprint: "fp-new",
    problems: [],
    ...overrides,
  };
}

export function detail(
  overrides: { summary?: Partial<McpServerSummary>; card?: Partial<McpTrustCard> } & Partial<
    Pick<McpServerDetail, "trustedFingerprint">
  > & { enabled?: boolean } = {},
): McpServerDetail {
  const base = summary(overrides.summary);
  return {
    record: {
      id: base.id,
      draft: { name: base.name },
      enabled: overrides.enabled ?? base.enabled,
      source: "manual",
      launchFingerprint: "fp-new",
      protocolHint: null,
      serverInfo: null,
      createdAtMs: 0,
      updatedAtMs: 0,
    },
    summary: base,
    trustCard: trustCard(overrides.card),
    trustedFingerprint: overrides.trustedFingerprint ?? null,
    secrets: [],
  };
}
