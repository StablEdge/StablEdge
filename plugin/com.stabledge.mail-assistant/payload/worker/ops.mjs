// Business operations exposed to the UI, the Agent (plugin_worker), triggers and the starter provider.
import { MailError } from "./errors.mjs";
import { buildMessage, parseAddressList, parseMessage } from "./mime.mjs";
import { publicPresets } from "./providers.mjs";
import {
  isAddress, isBlocked, normalizeBlockEntry, normalizeRule, replySubject
} from "./rules.mjs";
import {
  buildAccount, findAccount, forgetAccountSecret, loadBody, loadCache, loadConfig, loadState, publicAccount,
  removeAccountData,
  saveBody, saveCache, saveConfig, saveState, sealSecret, smtpSend, verifyAccount, withImap
} from "./service.mjs";
import { bodyRecord, syncAll } from "./sync.mjs";

const isZh = (locale) => String(locale ?? "zh-CN").toLowerCase().startsWith("zh");
const clampInt = (value, min, max, fallback) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

function recipients(value) {
  const list = Array.isArray(value)
    ? value.flatMap((item) => (typeof item === "string" ? parseAddressList(item) : [{ name: String(item?.name ?? ""), address: String(item?.address ?? "").toLowerCase() }]))
    : parseAddressList(String(value ?? ""));
  for (const item of list) {
    if (!isAddress(item.address)) throw new MailError("MAIL_INVALID_INPUT", `recipient ${item.address}`);
  }
  if (list.length > 50) throw new MailError("MAIL_INVALID_INPUT", "too many recipients");
  return list;
}

function requireText(value, field, max = 100000) {
  const text = String(value ?? "");
  if (!text.trim()) throw new MailError("MAIL_INVALID_INPUT", `${field} is empty`);
  if (text.length > max) throw new MailError("MAIL_INVALID_INPUT", `${field} too long`);
  return text;
}

function rulesView(config) {
  return {
    settings: config.settings,
    keyword_rules: config.keyword_rules,
    blocklist: config.blocklist
  };
}

async function fetchBody(account, uid) {
  const cached = await loadBody(account.id, uid);
  if (cached) return cached;
  const record = await withImap(account, async (client) => {
    const records = await client.fetch(String(uid), "UID FLAGS BODY.PEEK[]<0.4194304>");
    return records.find((item) => item.UID === uid) ?? null;
  });
  if (!record) throw new MailError("MAIL_NOT_FOUND", `uid ${uid}`);
  const parsed = parseMessage(record["BODY[]"] ?? Buffer.alloc(0));
  const body = bodyRecord(parsed);
  await saveBody(account.id, uid, body);
  const cache = await loadCache(account.id);
  const summary = cache.messages.find((item) => item.uid === uid);
  if (summary && !summary.snippet) {
    summary.snippet = parsed.text.replace(/\s+/g, " ").trim().slice(0, 160);
    summary.has_attachments = parsed.attachments.length > 0;
    await saveCache(account.id, cache);
  }
  return body;
}

async function setSeen(account, uids, seen) {
  await withImap(account, (client) => client.store(uids, seen ? "+FLAGS.SILENT" : "-FLAGS.SILENT", "\\Seen"));
  const cache = await loadCache(account.id);
  for (const item of cache.messages) if (uids.includes(item.uid)) item.seen = seen;
  await saveCache(account.id, cache);
}

function quoteOriginal(summary, body, locale) {
  const when = summary?.date ? new Date(summary.date).toLocaleString(isZh(locale) ? "zh-CN" : "en-US") : "";
  const who = summary?.from?.name ? `${summary.from.name} <${summary.from.address}>` : summary?.from?.address ?? "";
  const head = isZh(locale) ? `在 ${when}，${who} 写道：` : `On ${when}, ${who} wrote:`;
  const lines = String(body?.text ?? "").split(/\r?\n/).slice(0, 200).map((line) => `> ${line}`);
  return `${head}\n${lines.join("\n")}`;
}

function starterCards(state, config, locale) {
  const total = config.accounts.reduce((sum, account) => sum + (state.accounts[account.id]?.new_count ?? 0), 0);
  if (total <= 0) return { cards: [], expires_at: Date.now() + 300000 };
  const zh = isZh(locale);
  const recent = (state.recent_new ?? []).slice(0, 3)
    .map((item) => (zh ? `${item.from}《${item.subject}》` : `${item.from} "${item.subject}"`))
    .join(zh ? "、" : ", ");
  const label = zh ? `📬 收到 ${total} 封新邮件` : `📬 ${total} new email${total === 1 ? "" : "s"}`;
  const prompt = zh
    ? `邮件助手收到了 ${total} 封新邮件${recent ? `（最新：${recent}）` : ""}。请用邮件助手读取这些新邮件，逐封总结要点，标出需要我处理或回复的邮件；需要回复的先起草，等我确认后再发送。`
    : `Mail Assistant received ${total} new email${total === 1 ? "" : "s"}${recent ? ` (latest: ${recent})` : ""}. Use Mail Assistant to read them, summarize each one, and flag the ones I need to handle or answer. Draft replies first and wait for my confirmation before sending.`;
  return {
    cards: [{ id: "new-mail", label: label.slice(0, 40), prompt: prompt.slice(0, 2000) }],
    expires_at: Date.now() + 300000
  };
}

export const OPERATIONS = {
  async "account.list"(input) {
    const [config, state] = [await loadConfig(), await loadState()];
    return {
      accounts: config.accounts.map((account) => publicAccount(account, state)),
      presets: publicPresets(input?.locale)
    };
  },

  async "account.save"(input) {
    const config = await loadConfig();
    const existing = input?.account_id ? findAccount(config, input.account_id) : null;
    const { account, secret, endpointChanged } = await buildAccount(input, existing);
    if (config.accounts.some((item) => item.email === account.email && item.id !== account.id)) {
      throw new MailError("MAIL_ACCOUNT_EXISTS", account.email);
    }
    if (input?.verify !== false) {
      const check = await verifyAccount(account, secret || undefined);
      if (!check.imap.ok || !check.smtp.ok) {
        const failed = !check.imap.ok ? check.imap.error : check.smtp.error;
        throw new MailError(String(failed).split(":")[0], String(failed).slice(String(failed).indexOf(":") + 1));
      }
    }
    if (secret) await sealSecret(account, secret);
    const state = await loadState();
    if (endpointChanged && existing) {
      delete state.accounts[account.id];
      await removeAccountData(account.id);
    }
    config.accounts = existing
      ? config.accounts.map((item) => (item.id === account.id ? account : item))
      : [...config.accounts, account];
    await saveConfig(config);
    await saveState(state);
    return { account: publicAccount(account, state) };
  },

  async "account.remove"(input) {
    const config = await loadConfig();
    const account = findAccount(config, input?.account_id);
    config.accounts = config.accounts.filter((item) => item.id !== account.id);
    config.keyword_rules = config.keyword_rules.map((rule) => ({
      ...rule, account_ids: (rule.account_ids ?? []).filter((id) => id !== account.id)
    }));
    await saveConfig(config);
    const state = await loadState();
    delete state.accounts[account.id];
    delete state.auto_reply_log[account.id];
    state.recent_new = state.recent_new.filter((item) => item.account_id !== account.id);
    await saveState(state);
    await removeAccountData(account.id);
    await forgetAccountSecret(account);
    return { removed: true, account_id: account.id };
  },

  async "account.test"(input) {
    const config = await loadConfig();
    return verifyAccount(findAccount(config, input?.account_id));
  },

  async "mail.sync"(input) {
    const config = await loadConfig();
    const state = await loadState();
    const report = await syncAll(config, state, input?.account_id);
    await saveState(state);
    const result = {
      accounts: report,
      new_total: config.accounts.reduce((sum, account) => sum + (state.accounts[account.id]?.new_count ?? 0), 0)
    };
    // Let the user-chosen poll interval drive the interval trigger (never shorter than the manifest minimum).
    if (input?._trigger?.kind === "interval") {
      result.next_run_in_seconds = clampInt(config.settings.poll_minutes, 1, 1440, 2) * 60;
    }
    return result;
  },

  async "mail.list"(input) {
    const config = await loadConfig();
    const state = await loadState();
    const limit = clampInt(input?.limit, 1, 200, 30);
    const offset = clampInt(input?.offset, 0, 100000, 0);
    const query = String(input?.query ?? "").trim().toLowerCase();
    const accounts = config.accounts.filter((account) => !input?.account_id || account.id === input.account_id);
    let messages = [];
    for (const account of accounts) {
      const cache = await loadCache(account.id);
      for (const item of cache.messages) {
        const blocked = item.blocked || isBlocked(item.from?.address, config.blocklist);
        if (blocked && !input?.include_blocked) continue;
        const isNew = item.arrived_at > (state.ack_at ?? 0) && !blocked;
        if (input?.only_new && !isNew) continue;
        if (input?.only_unread && item.seen) continue;
        if (query && !`${item.subject} ${item.from?.name} ${item.from?.address} ${item.snippet}`.toLowerCase().includes(query)) continue;
        messages.push({ account_id: account.id, account_email: account.email, ...item, blocked, is_new: isNew });
      }
    }
    messages.sort((a, b) => (b.received_at ?? b.date ?? 0) - (a.received_at ?? a.date ?? 0));
    const total = messages.length;
    messages = messages.slice(offset, offset + limit);
    const newTotal = config.accounts.reduce((sum, account) => sum + (state.accounts[account.id]?.new_count ?? 0), 0);
    if (input?.ack) await OPERATIONS["mail.ack"]();
    return { messages, total, new_count: input?.ack ? 0 : newTotal };
  },

  async "mail.ack"() {
    const state = await loadState();
    for (const status of Object.values(state.accounts)) status.new_count = 0;
    state.recent_new = [];
    state.ack_at = Date.now();
    await saveState(state);
    return { acknowledged: true };
  },

  async "mail.get"(input) {
    const config = await loadConfig();
    const account = findAccount(config, input?.account_id);
    const uid = clampInt(input?.uid, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!uid) throw new MailError("MAIL_INVALID_INPUT", "uid");
    const body = await fetchBody(account, uid);
    const cache = await loadCache(account.id);
    const summary = cache.messages.find((item) => item.uid === uid) ?? null;
    const maxChars = clampInt(input?.max_chars, 200, 200000, 20000);
    if (input?.mark_read && summary && !summary.seen) await setSeen(account, [uid], true);
    return {
      message: {
        account_id: account.id,
        account_email: account.email,
        uid,
        ...(summary ?? {}),
        seen: input?.mark_read ? true : summary?.seen ?? false,
        to: body.to,
        cc: body.cc,
        reply_to: body.reply_to,
        text: body.text.slice(0, maxChars),
        text_truncated: body.text.length > maxChars,
        has_html: body.has_html,
        attachments: body.attachments
      }
    };
  },

  async "mail.mark_read"(input) {
    const config = await loadConfig();
    const account = findAccount(config, input?.account_id);
    const uids = (Array.isArray(input?.uids) ? input.uids : [input?.uid]).map(Number).filter((n) => n > 0).slice(0, 500);
    if (!uids.length) throw new MailError("MAIL_INVALID_INPUT", "uids");
    await setSeen(account, uids, input?.seen !== false);
    return { updated: uids.length };
  },

  async "mail.send"(input) {
    const config = await loadConfig();
    const account = findAccount(config, input?.account_id);
    const to = recipients(input?.to);
    const cc = recipients(input?.cc ?? []);
    if (!to.length) throw new MailError("MAIL_INVALID_INPUT", "to");
    const { raw, message_id: messageId } = buildMessage({
      from: { name: account.display_name, address: account.email },
      to,
      cc,
      subject: String(input?.subject ?? "").slice(0, 500),
      text: requireText(input?.text, "text")
    });
    const sent = await smtpSend(account, { from: account.email, to: [...to, ...cc].map((item) => item.address) }, raw);
    return { sent: true, message_id: messageId, ...sent };
  },

  async "mail.reply"(input) {
    const config = await loadConfig();
    const account = findAccount(config, input?.account_id);
    const uid = clampInt(input?.uid, 1, Number.MAX_SAFE_INTEGER, 0);
    const text = requireText(input?.text, "text");
    if (!uid) throw new MailError("MAIL_INVALID_INPUT", "uid");
    const body = await fetchBody(account, uid);
    const cache = await loadCache(account.id);
    const summary = cache.messages.find((item) => item.uid === uid);
    const target = body.reply_to?.[0] ?? summary?.from;
    if (!target?.address) throw new MailError("MAIL_NOT_FOUND", "original sender");
    const own = new Set(config.accounts.map((item) => item.email));
    const cc = input?.reply_all
      ? [...body.to, ...body.cc].filter((item) => !own.has(item.address) && item.address !== target.address)
      : [];
    const full = input?.include_quote === false ? text : `${text}\n\n${quoteOriginal(summary, body, input?.locale)}`;
    const { raw, message_id: messageId } = buildMessage({
      from: { name: account.display_name, address: account.email },
      to: [target],
      cc,
      subject: replySubject(input?.subject ?? summary?.subject ?? ""),
      text: full,
      in_reply_to: body.message_id || undefined,
      references: [...(body.references ?? []), body.message_id].filter(Boolean).slice(-20)
    });
    const sent = await smtpSend(account, { from: account.email, to: [target, ...cc].map((item) => item.address) }, raw);
    try {
      await withImap(account, (client) => client.store([uid], "+FLAGS.SILENT", "\\Answered \\Seen"));
      if (summary) {
        summary.answered = true;
        summary.seen = true;
        await saveCache(account.id, cache);
      }
    } catch {
      // the mail was sent; failing to set the flag is not fatal
    }
    return { sent: true, message_id: messageId, to: target.address, cc: cc.map((item) => item.address), ...sent };
  },

  async "rules.get"() {
    return rulesView(await loadConfig());
  },

  async "rules.save"(input) {
    const config = await loadConfig();
    if (input?.settings) {
      const next = input.settings;
      config.settings = {
        ...config.settings,
        poll_minutes: clampInt(next.poll_minutes ?? config.settings.poll_minutes, 1, 1440, 2),
        block_action: next.block_action === "delete" ? "delete" : next.block_action === "read" ? "read" : config.settings.block_action,
        auto_reply_enabled: next.auto_reply_enabled ?? config.settings.auto_reply_enabled,
        auto_reply_hourly_limit: clampInt(next.auto_reply_hourly_limit ?? config.settings.auto_reply_hourly_limit, 1, 200, 20)
      };
    }
    if (Array.isArray(input?.keyword_rules)) {
      if (input.keyword_rules.length > 50) throw new MailError("MAIL_INVALID_INPUT", "too many rules");
      config.keyword_rules = input.keyword_rules.map(normalizeRule);
    }
    if (Array.isArray(input?.blocklist)) {
      if (input.blocklist.length > 2000) throw new MailError("MAIL_INVALID_INPUT", "blocklist too long");
      config.blocklist = [...new Set(input.blocklist.map(normalizeBlockEntry))];
    }
    await saveConfig(config);
    return rulesView(config);
  },

  async "blocklist.add"(input) {
    const config = await loadConfig();
    const entries = (Array.isArray(input?.entries) ? input.entries : [input?.entry]).filter(Boolean).map(normalizeBlockEntry);
    if (!entries.length) throw new MailError("MAIL_INVALID_INPUT", "entries");
    config.blocklist = [...new Set([...config.blocklist, ...entries])].slice(0, 2000);
    await saveConfig(config);
    return rulesView(config);
  },

  async "blocklist.remove"(input) {
    const config = await loadConfig();
    const entries = new Set((Array.isArray(input?.entries) ? input.entries : [input?.entry]).map((item) => String(item ?? "").toLowerCase()));
    config.blocklist = config.blocklist.filter((item) => !entries.has(item));
    await saveConfig(config);
    return rulesView(config);
  },

  async "starter.list"(input) {
    const [config, state] = [await loadConfig(), await loadState()];
    return starterCards(state, config, input?.locale);
  }
};
