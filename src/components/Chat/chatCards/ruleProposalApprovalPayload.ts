const RULE_PROPOSAL_TARGETS = new Set(["AGENTS.md", "AGENTS.override.md"]);

export interface RuleProposalApprovalPayload {
  proposalId: string;
  workspaceUuid: string;
  memberId: string;
  memberName: string;
  targetPath: string;
  scopeRoot: string;
  targetKind: "agents" | "override";
  targetBackend: "local" | "remote";
  beforeExists: boolean;
  beforeHash: string;
  afterHash: string;
  proposalRevision: string;
  chainRevision: string;
  unifiedDiff: string;
  tracked: boolean;
  inheritedRules: Array<{
    relativePath: string;
    sourceKind: string;
    scopeRoot: string;
    contentHash: string;
    deprecatedSource: boolean;
  }>;
  overrideImpact: boolean;
  replacesLegacy: string[];
}

export function parseRuleProposalApproval(
  input: Record<string, unknown>,
): RuleProposalApprovalPayload | null {
  const proposalId = stringField(input, "proposal_id");
  const workspaceUuid = stringField(input, "workspace_uuid");
  const memberId = stringField(input, "member_id");
  const memberName = stringField(input, "member_name");
  const targetPath = stringField(input, "target_path");
  const scopeRoot = stringField(input, "scope_root");
  const targetKind = stringField(input, "target_kind");
  const targetBackend = stringField(input, "target_backend");
  const beforeHash = stringField(input, "before_hash");
  const afterHash = stringField(input, "after_hash");
  const proposalRevision = stringField(input, "proposal_revision");
  const chainRevision = stringField(input, "chain_revision");
  const unifiedDiff = stringField(input, "unified_diff");
  const inheritedRules = parseInheritedRules(input.inherited_rules);
  const replacesLegacy = stringArray(input.replaces_legacy);
  if (
    !proposalId ||
    !workspaceUuid ||
    !memberId ||
    !memberName ||
    !isRelativeRuleTarget(targetPath) ||
    !isScopeRoot(scopeRoot) ||
    !["agents", "override"].includes(targetKind) ||
    !["local", "remote"].includes(targetBackend) ||
    !beforeHash.startsWith("sha256:") ||
    !afterHash.startsWith("sha256:") ||
    !proposalRevision.startsWith("sha256:") ||
    !chainRevision.startsWith("sha256:") ||
    !unifiedDiff.startsWith(`--- a/${targetPath}\n+++ b/${targetPath}\n`) ||
    inheritedRules === null ||
    replacesLegacy === null
  ) {
    return null;
  }
  return {
    proposalId,
    workspaceUuid,
    memberId,
    memberName,
    targetPath,
    scopeRoot,
    targetKind: targetKind as "agents" | "override",
    targetBackend: targetBackend as "local" | "remote",
    beforeExists: input.before_exists === true,
    beforeHash,
    afterHash,
    proposalRevision,
    chainRevision,
    unifiedDiff,
    tracked: input.tracked === true,
    inheritedRules,
    overrideImpact: input.override_impact === true,
    replacesLegacy,
  };
}

function stringField(input: Record<string, unknown>, key: string): string {
  return typeof input[key] === "string" ? input[key] : "";
}

function isRelativeRuleTarget(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\\") || value.includes(":")) return false;
  const segments = value.split("/");
  return (
    segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..") &&
    RULE_PROPOSAL_TARGETS.has(segments.at(-1) ?? "")
  );
}

function isScopeRoot(value: string): boolean {
  return value === "" || (!value.startsWith("/") && !value.includes("\\") && !value.includes(".."));
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

function parseInheritedRules(value: unknown): RuleProposalApprovalPayload["inheritedRules"] | null {
  if (!Array.isArray(value)) return null;
  const parsed = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    const relativePath = stringField(record, "relative_path");
    const sourceKind = stringField(record, "source_kind");
    const scopeRoot = stringField(record, "scope_root");
    const contentHash = stringField(record, "content_hash");
    if (!relativePath || !sourceKind || !contentHash.startsWith("sha256:")) return null;
    parsed.push({
      relativePath,
      sourceKind,
      scopeRoot,
      contentHash,
      deprecatedSource: record.deprecated_source === true,
    });
  }
  return parsed;
}
