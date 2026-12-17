// Blocklist matching, keyword auto-reply rules and auto-reply loop guards.
import crypto from "node:crypto";
import { MailError } from "./errors.mjs";

const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export const isAddress = (value) => ADDRESS.test(String(value ?? ""));

export function normalizeBlockEntry(value) {
  let entry = String(value ?? "").trim().toLowerCase().replace(/^mailto:/, "");
  const angle = /<([^>]+)>/.exec(entry);
  if (angle) entry = angle[1].trim();
  if (entry.startsWith("*@")) entry = entry.slice(1);
  if (entry.startsWith("*.")) entry = `@${entry.slice(2)}`;
  if (entry.startsWith("@")) {
    if (!DOMAIN.test(entry.slice(1))) throw new MailError("MAIL_INVALID_INPUT", `blocklist entry ${entry}`);
    return entry;
  }
  if (DOMAIN.test(entry)) return `@${entry}`;
  if (!isAddress(entry)) throw new MailError("MAIL_INVALID_INPUT", `blocklist entry ${entry}`);
  return entry;
}

export function isBlocked(address, blocklist) {
  const addr = String(address ?? "").toLowerCase();
  const domain = addr.split("@")[1] ?? "";
  return (blocklist ?? []).some((entry) => {
    if (entry.startsWith("@")) {
      const target = entry.slice(1);
      return domain === target || domain.endsWith(`.${target}`);
    }
    return addr === entry;
  });
}

const SCOPES = new Set(["subject", "body", "subject_body"]);

export function normalizeRule(input) {
  const keywords = (Array.isArray(input?.keywords) ? input.keywords : String(input?.keywords ?? "").split(/[,，\n]/))
    .map((word) => String(word).trim())
    .filter(Boolean)
    .slice(0, 30);
  const replyText = String(input?.reply_text ?? "").trim();
  if (!keywords.length) throw new MailError("MAIL_INVALID_INPUT", "rule needs at least one keyword");
  if (!replyText) throw new MailError("MAIL_INVALID_INPUT", "rule needs reply_text");
  if (replyText.length > 10000) throw new MailError("MAIL_INVALID_INPUT", "reply_text too long");
  const cooldown = Number(input?.cooldown_hours ?? 24);
  return {
    id: /^[a-z0-9_-]{1,40}$/i.test(input?.id ?? "") ? input.id : `rule_${crypto.randomBytes(4).toString("hex")}`,
    name: String(input?.name ?? keywords[0]).trim().slice(0, 60) || keywords[0],
    enabled: input?.enabled !== false,
    keywords,
    match: input?.match === "all" ? "all" : "any",
    scope: SCOPES.has(input?.scope) ? input.scope : "subject_body",
    reply_text: replyText,
    mark_read: Boolean(input?.mark_read),
    cooldown_hours: Number.isFinite(cooldown) ? Math.min(720, Math.max(0, cooldown)) : 24,
    account_ids: Array.isArray(input?.account_ids) ? input.account_ids.map(String).slice(0, 20) : []
  };
}

export function findMatchingRule(rules, parsed, accountId) {
  const subject = parsed.subject.toLowerCase();
  const body = parsed.text.slice(0, 20000).toLowerCase();
  for (const rule of rules ?? []) {
    if (!rule.enabled) continue;
    if (rule.account_ids?.length && !rule.account_ids.includes(accountId)) continue;
    const haystack = rule.scope === "subject" ? subject : rule.scope === "body" ? body : `${subject}\n${body}`;
    const hits = rule.keywords.map((word) => haystack.includes(word.toLowerCase()));
    if (rule.match === "all" ? hits.every(Boolean) : hits.some(Boolean)) return rule;
  }
  return null;
}

const ROBOT_SENDER = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|bounce[-+.].*|.*-bounces?)(\+.*)?@/i;

// Returns null when an automatic reply is allowed, otherwise a short reason code.
export function autoReplyBlocker(parsed, ownAddresses) {
  const sender = parsed.reply_to?.[0]?.address || parsed.from.address;
  if (!isAddress(sender)) return "no_sender";
  if (ownAddresses.has(sender) || ownAddresses.has(parsed.from.address)) return "own_address";
  if (ROBOT_SENDER.test(sender) || ROBOT_SENDER.test(parsed.from.address)) return "robot_sender";
  const auto = parsed.auto ?? {};
  if (auto.auto_submitted && auto.auto_submitted !== "no") return "auto_submitted";
  if (["bulk", "junk", "list"].includes(auto.precedence)) return "bulk";
  if (auto.list) return "mailing_list";
  if (/\b(all|autoreply|oof)\b/.test(auto.suppress ?? "")) return "suppressed";
  if (/^<\s*>$/.test(auto.return_path ?? "")) return "null_return_path";
  return null;
}

export function renderReplyText(template, parsed) {
  return template
    .replaceAll("{sender_name}", parsed.from.name || parsed.from.address)
    .replaceAll("{sender}", parsed.from.address)
    .replaceAll("{subject}", parsed.subject);
}

export function replySubject(subject) {
  const text = String(subject ?? "").trim();
  return /^(re|回复|答复|aw|sv)\s*[:：]/i.test(text) ? text : `Re: ${text}`;
}
