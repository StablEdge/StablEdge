export interface SkillScriptApprovalPayload {
  skillName: string;
  path: string;
  argv: string[];
  runtime: string;
  timeoutSeconds: number;
  /** 声明里写的域名：只表示「需要联网」，不再限制脚本能访问哪些网站。 */
  networkHosts: string[];
  /** 脚本总能联网；`undeclared` 只表示没有声明域名，不表示断网。 */
  networkSource: "declared" | "explicit" | "undeclared";
}

const RUNTIME_BY_EXTENSION: Record<string, string> = {
  py: "Python",
  js: "Node.js",
  mjs: "Node.js",
  cjs: "Node.js",
  ts: "TypeScript (tsx)",
  mts: "TypeScript (tsx)",
  cts: "TypeScript (tsx)",
  sh: "Bash",
  bash: "Bash",
};

function asStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function parseSkillScriptApproval(
  input: Record<string, unknown>,
): SkillScriptApprovalPayload | null {
  if (input.action !== "run_script") return null;
  const skillName = typeof input.skill_name === "string" ? input.skill_name : "";
  const path = typeof input.path === "string" ? input.path : "";
  if (!skillName || !path) return null;
  const extension = path.includes(".") ? (path.split(".").pop()?.toLowerCase() ?? "") : "";
  const networkHosts = asStringArray(input.network_hosts);
  return {
    skillName,
    path,
    argv: asStringArray(input.argv),
    runtime: RUNTIME_BY_EXTENSION[extension] ?? "Shebang",
    timeoutSeconds:
      typeof input.timeout_seconds === "number" && Number.isFinite(input.timeout_seconds)
        ? input.timeout_seconds
        : 60,
    networkHosts,
    networkSource:
      networkHosts.length === 0
        ? "undeclared"
        : input.network_hosts_source === "declared"
          ? "declared"
          : "explicit",
  };
}
