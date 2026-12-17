// Incremental INBOX sync: new mail detection, blocklist, keyword auto-replies.
import { MailError } from "./errors.mjs";
import { uidSet } from "./imap.mjs";
import { buildMessage, parseMessage } from "./mime.mjs";
import {
  autoReplyBlocker, findMatchingRule, isBlocked, renderReplyText, replySubject
} from "./rules.mjs";
import {
  CACHE_LIMIT, loadCache, removeBody, saveBody, saveCache, smtpSend, withImap
} from "./service.mjs";

const BASELINE_COUNT = 30;
const MAX_NEW_PER_SYNC = 50;
const MAX_AUTO_REPLIES_PER_SYNC = 10;
const BODY_PARTIAL = 1024 * 1024;
const SYNC_BUDGET_MS = 80000;

const flagsOf = (record) => (Array.isArray(record.FLAGS) ? record.FLAGS.map((flag) => String(flag).toLowerCase()) : []);
const internalDate = (record) => {
  const text = String(record.INTERNALDATE ?? "").trim().replace(/^(\d{1,2})-(\w{3})-(\d{4})/, "$1 $2 $3");
  const value = Date.parse(text);
  return Number.isFinite(value) ? value : null;
};

export function summarize(record, parsed, arrivedAt) {
  const flags = flagsOf(record);
  return {
    uid: record.UID,
    from: parsed.from,
    subject: parsed.subject,
    date: parsed.date ?? internalDate(record),
    received_at: internalDate(record) ?? parsed.date,
    seen: flags.includes("\\seen"),
    answered: flags.includes("\\answered"),
    snippet: parsed.text.replace(/\s+/g, " ").trim().slice(0, 160),
    has_attachments: parsed.attachments.length > 0,
    arrived_at: arrivedAt
  };
}

export function bodyRecord(parsed) {
  return {
    to: parsed.to,
    cc: parsed.cc,
    reply_to: parsed.reply_to,
    message_id: parsed.message_id,
    references: parsed.references,
    text: parsed.text.slice(0, 200000),
    has_html: parsed.has_html,
    attachments: parsed.attachments.slice(0, 50)
  };
}

async function trimCache(accountId, cache) {
  cache.messages.sort((a, b) => b.uid - a.uid);
  const removed = cache.messages.splice(CACHE_LIMIT);
  for (const item of removed) await removeBody(accountId, item.uid);
}

function hourlyCount(state, accountId, now) {
  const log = (state.auto_reply_log[accountId] ?? []).filter((at) => now - at < 3600000);
  state.auto_reply_log[accountId] = log;
  return log.length;
}

async function tryAutoReply(context, parsed, summary) {
  const { account, config, state, ownAddresses, now, counters } = context;
  if (!config.settings.auto_reply_enabled) return;
  const rule = findMatchingRule(config.keyword_rules, parsed, account.id);
  if (!rule) return;
  const blocker = autoReplyBlocker(parsed, ownAddresses);
  const sender = parsed.reply_to?.[0]?.address || parsed.from.address;
  const markKey = `${account.id}|${rule.id}|${sender}`;
  const last = state.auto_reply_marks[markKey] ?? 0;
  let skip = blocker;
  if (!skip && rule.cooldown_hours > 0 && now - last < rule.cooldown_hours * 3600000) skip = "cooldown";
  if (!skip && hourlyCount(state, account.id, now) >= config.settings.auto_reply_hourly_limit) skip = "hourly_limit";
  if (!skip && counters.auto_replied >= MAX_AUTO_REPLIES_PER_SYNC) skip = "sync_limit";
  if (skip) {
    summary.auto_reply = { rule_id: rule.id, rule_name: rule.name, status: "skipped", reason: skip, at: now };
    return;
  }
  const { raw } = buildMessage({
    from: { name: account.display_name, address: account.email },
    to: [{ name: parsed.reply_to?.[0]?.name || parsed.from.name, address: sender }],
    subject: replySubject(parsed.subject),
    text: renderReplyText(rule.reply_text, parsed),
    in_reply_to: parsed.message_id || undefined,
    references: [...parsed.references, parsed.message_id].filter(Boolean).slice(-20),
    extra_headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" }
  });
  try {
    await smtpSend(account, { from: account.email, to: [sender] }, raw);
    state.auto_reply_marks[markKey] = now;
    state.auto_reply_log[account.id].push(now);
    counters.auto_replied += 1;
    summary.auto_reply = { rule_id: rule.id, rule_name: rule.name, status: "sent", at: now };
    context.answered.push(summary.uid);
    if (rule.mark_read) context.markRead.push(summary.uid);
  } catch (error) {
    summary.auto_reply = { rule_id: rule.id, rule_name: rule.name, status: "failed", reason: error.code ?? "MAIL_SMTP_REJECTED", at: now };
  }
}

async function baseline(client, box, cache, status, arrivedAt) {
  status.uidvalidity = box.uidvalidity;
  let lastUid = box.uidnext ? box.uidnext - 1 : 0;
  cache.messages = [];
  if (box.exists > 0) {
    const from = Math.max(1, box.exists - BASELINE_COUNT + 1);
    const records = await client.fetch(`${from}:${box.exists}`, "UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER]", { uid: false });
    for (const record of records) {
      const parsed = parseMessage(record["BODY[HEADER]"] ?? Buffer.alloc(0));
      cache.messages.push(summarize(record, parsed, arrivedAt));
      lastUid = Math.max(lastUid, record.UID);
    }
  }
  status.last_uid = lastUid;
  return { baseline: true, new: 0, blocked: 0, auto_replied: 0 };
}

async function refreshFlags(client, cache) {
  if (!cache.messages.length) return;
  const records = await client.fetch(uidSet(cache.messages.map((item) => item.uid)), "UID FLAGS");
  const byUid = new Map(records.map((record) => [record.UID, flagsOf(record)]));
  cache.messages = cache.messages.filter((item) => byUid.has(item.uid));
  for (const item of cache.messages) {
    const flags = byUid.get(item.uid);
    item.seen = flags.includes("\\seen");
    item.answered = flags.includes("\\answered");
  }
}

export async function syncAccount(account, config, state, now) {
  const status = (state.accounts[account.id] ??= {});
  const cache = await loadCache(account.id);
  const ownAddresses = new Set(config.accounts.map((item) => item.email));
  const counters = { new: 0, blocked: 0, auto_replied: 0 };
  const result = await withImap(account, async (client, box) => {
    if (!box.uidvalidity || status.uidvalidity !== box.uidvalidity || !Number.isFinite(status.last_uid)) {
      // Mail that existed before the account was added is never counted as "new".
      return baseline(client, box, cache, status, 0);
    }
    await refreshFlags(client, cache);
    const found = (await client.uidSearch(`UID ${status.last_uid + 1}:*`)).filter((uid) => uid > status.last_uid);
    found.sort((a, b) => a - b);
    const skipped = found.slice(0, Math.max(0, found.length - MAX_NEW_PER_SYNC));
    const toFetch = found.slice(skipped.length);
    const context = { account, config, state, ownAddresses, now, counters, answered: [], markRead: [] };
    const blockedUids = [];
    const records = toFetch.length
      ? await client.fetch(uidSet(toFetch), `UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.${BODY_PARTIAL}>`)
      : [];
    records.sort((a, b) => a.UID - b.UID);
    for (const record of records) {
      const parsed = parseMessage(record["BODY[]"] ?? Buffer.alloc(0));
      const summary = summarize(record, parsed, now);
      if (isBlocked(parsed.from.address, config.blocklist)) {
        summary.blocked = true;
        counters.blocked += 1;
        blockedUids.push(record.UID);
      } else {
        counters.new += 1;
        state.recent_new.unshift({ account_id: account.id, from: parsed.from.name || parsed.from.address, subject: parsed.subject.slice(0, 80), at: now });
        await tryAutoReply(context, parsed, summary);
      }
      cache.messages = cache.messages.filter((item) => item.uid !== summary.uid);
      cache.messages.push(summary);
      await saveBody(account.id, record.UID, bodyRecord(parsed));
    }
    counters.new += skipped.length;
    if (blockedUids.length) {
      if (config.settings.block_action === "delete") await client.remove(blockedUids);
      else await client.store(blockedUids, "+FLAGS.SILENT", "\\Seen");
    }
    if (context.answered.length) await client.store(context.answered, "+FLAGS.SILENT", "\\Answered");
    if (context.markRead.length) await client.store(context.markRead, "+FLAGS.SILENT", "\\Seen");
    for (const item of cache.messages) {
      if (blockedUids.includes(item.uid)) item.seen = true;
      if (context.answered.includes(item.uid)) item.answered = true;
      if (context.markRead.includes(item.uid)) item.seen = true;
    }
    if (config.settings.block_action === "delete") {
      cache.messages = cache.messages.filter((item) => !blockedUids.includes(item.uid));
    }
    if (found.length) status.last_uid = Math.max(status.last_uid, ...found);
    return { baseline: false, ...counters };
  });
  await trimCache(account.id, cache);
  await saveCache(account.id, cache);
  status.new_count = (status.new_count ?? 0) + result.new;
  state.recent_new = state.recent_new.slice(0, 5);
  return result;
}

export async function syncAll(config, state, accountId) {
  const started = Date.now();
  const report = [];
  const targets = config.accounts.filter((account) => account.enabled !== false && (!accountId || account.id === accountId));
  if (accountId && !targets.length) throw new MailError("MAIL_ACCOUNT_NOT_FOUND", accountId);
  for (const account of targets) {
    const status = (state.accounts[account.id] ??= {});
    if (Date.now() - started > SYNC_BUDGET_MS) {
      report.push({ account_id: account.id, deferred: true });
      continue;
    }
    try {
      const result = await syncAccount(account, config, state, Date.now());
      status.last_sync_at = Date.now();
      status.last_error = null;
      report.push({ account_id: account.id, ...result });
    } catch (error) {
      status.last_error = { code: error.code ?? "MAIL_PROTOCOL_ERROR", message: String(error.message).slice(0, 300), at: Date.now() };
      report.push({ account_id: account.id, error: status.last_error });
    }
  }
  return report;
}
