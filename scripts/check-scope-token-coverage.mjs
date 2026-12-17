import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(repo, "src-tauri", "src");
const exemptionsPath = path.join(repo, "src-tauri", "scope-token-exemptions.json");

// Account-scoped state mutations must carry an AccountScopeToken and pass require_current_scope.
const WRITE_VERB =
  /_(save|set|update|delete|create|upsert|remove|write|clear|import|merge|apply|rename|move|migrate|reset|restore|rebind|append|add|pin|unpin|archive|approve|revoke|install|uninstall|enable|disable|register|unregister|acknowledge|put|store|edit|replace|commit|discard|cleanup)(_|$)/;

const compatibilityWrites = [];
const commands = new Map();

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile() && entry.name.endsWith(".rs")) {
      const text = fs.readFileSync(full, "utf8");
      if (text.includes("compatibility_write")) compatibilityWrites.push(path.relative(repo, full));
      collectCommands(text, path.relative(repo, full));
    }
  }
}

function collectCommands(text, file) {
  const pattern = /#\[tauri::command\][\s\S]*?pub\s+(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const name = match[1];
    const signatureEnd = text.indexOf("{", pattern.lastIndex);
    const nextCommand = text.indexOf("#[tauri::command]", pattern.lastIndex);
    const signature = text.slice(pattern.lastIndex, signatureEnd);
    const body = text.slice(signatureEnd, nextCommand === -1 ? text.length : nextCommand);
    // The body must forward the token to a guard; require_current_scope rejects a missing one.
    const param = /(\w+)\s*:\s*(?:Option<)?(?:crate::state::)?AccountScopeToken\b/.exec(
      signature,
    )?.[1];
    commands.set(name, {
      file,
      guarded: Boolean(param) && new RegExp(`\\b${param}\\b`).test(body),
    });
  }
}

walk(root);

const policy = JSON.parse(
  fs.readFileSync(path.join(repo, "src-tauri", "command-policy.json"), "utf8"),
);
const exemptions = JSON.parse(fs.readFileSync(exemptionsPath, "utf8")).commands;
const exempt = new Map(exemptions.map((item) => [item.name, item.reason]));

const unguarded = [];
for (const entry of policy.commands) {
  if (entry.status !== "active" || !WRITE_VERB.test(entry.name)) continue;
  const command = commands.get(entry.name);
  if (!command || command.guarded || exempt.has(entry.name)) continue;
  unguarded.push(`${entry.name} (${command.file})`);
}

const staleExemptions = exemptions
  .filter((item) => commands.get(item.name)?.guarded || !commands.has(item.name))
  .map((item) => item.name);
const KINDS = new Set(["scope-entry", "not-account-data", "workspace-files", "read-only", "debt"]);
const missingReasons = exemptions
  .filter((item) => !item.reason?.trim() || !KINDS.has(item.kind))
  .map((item) => item.name);
const debtCount = exemptions.filter((item) => item.kind === "debt").length;

const failures = [];
if (compatibilityWrites.length > 0) {
  failures.push(
    `scope-token compatibility writes are forbidden after S6:\n${compatibilityWrites.join("\n")}`,
  );
}
if (unguarded.length > 0) {
  failures.push(
    `write commands without AccountScopeToken + require_current_scope (guard them, or add a reasoned exemption to src-tauri/scope-token-exemptions.json):\n${unguarded.join("\n")}`,
  );
}
if (staleExemptions.length > 0) {
  failures.push(
    `stale scope-token exemptions (command guarded or removed):\n${staleExemptions.join("\n")}`,
  );
}
if (missingReasons.length > 0) {
  failures.push(
    `scope-token exemptions need a reason and a kind (${[...KINDS].join(", ")}):\n${missingReasons.join("\n")}`,
  );
}
// Releases ship to every customer, so unguarded account writes may not remain as debt.
if (process.argv.includes("--release") && debtCount > 0) {
  failures.push(
    `release blocked: ${debtCount} account writes are still scope-token debt:\n${exemptions
      .filter((item) => item.kind === "debt")
      .map((item) => item.name)
      .join("\n")}`,
  );
}
if (failures.length > 0) throw new Error(failures.join("\n\n"));

console.log(
  `scope token coverage: ${commands.size} commands scanned, no new unguarded writes, ${exemptions.length} exemptions (${debtCount} debt)`,
);
