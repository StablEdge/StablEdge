// Config / state / cache helpers and connection helpers shared by operations.
import crypto from "node:crypto";
import { assertEndpoint } from "./conn.mjs";
import { MailError } from "./errors.mjs";
import { ImapClient } from "./imap.mjs";
import { detectProvider, findProvider } from "./providers.mjs";
import { isAddress } from "./rules.mjs";
import { sendMail, verifySmtp } from "./smtp.mjs";
import {
  forgetSecret, migrateLegacySecrets, protectSecret, readJson, removePath, revealSecret, writeJson
} from "./store.mjs";

export const CACHE_LIMIT = 200;

const DEFAULT_CONFIG = {
  version: 1,
  accounts: [],
  settings: { poll_minutes: 2, block_action: "read", auto_reply_enabled: true, auto_reply_hourly_limit: 20 },
  keyword_rules: [],
  blocklist: []
};

const DEFAULT_STATE = { version: 1, accounts: {}, ack_at: 0, recent_new: [], auto_reply_marks: {}, auto_reply_log: {} };

export async function loadConfig() {
  const config = await readJson("config.json", DEFAULT_CONFIG);
  config.settings = { ...DEFAULT_CONFIG.settings, ...(config.settings ?? {}) };
  config.accounts ??= [];
  config.keyword_rules ??= [];
  config.blocklist ??= [];
  // macOS：旧版 `b64:` 授权码搬进钥匙串（§82）；其它平台恒为 false。
  if (await migrateLegacySecrets(config.accounts)) await writeJson("config.json", config);
  return config;
}

export const saveConfig = (config) => writeJson("config.json", config);

export async function loadState() {
  const state = await readJson("state.json", DEFAULT_STATE);
  return { ...structuredClone(DEFAULT_STATE), ...state };
}

export const saveState = (state) => writeJson("state.json", state);

const safeId = (id) => {
  if (!/^acc_[a-f0-9]{8,32}$/.test(String(id ?? ""))) throw new MailError("MAIL_INVALID_INPUT", "account_id");
  return id;
};

export async function loadCache(accountId) {
  return readJson(`cache/${safeId(accountId)}.json`, { messages: [] });
}

export const saveCache = (accountId, cache) => writeJson(`cache/${safeId(accountId)}.json`, cache);

export async function loadBody(accountId, uid) {
  return readJson(`bodies/${safeId(accountId)}/${Number(uid)}.json`, null);
}

export const saveBody = (accountId, uid, body) => writeJson(`bodies/${safeId(accountId)}/${Number(uid)}.json`, body);
export const removeBody = (accountId, uid) => removePath(`bodies/${safeId(accountId)}/${Number(uid)}.json`);

export async function removeAccountData(accountId) {
  await removePath(`cache/${safeId(accountId)}.json`);
  await removePath(`bodies/${safeId(accountId)}`);
}

export function findAccount(config, accountId) {
  const account = config.accounts.find((item) => item.id === accountId);
  if (!account) throw new MailError("MAIL_ACCOUNT_NOT_FOUND", String(accountId ?? ""));
  return account;
}

export function publicAccount(account, state) {
  const status = state.accounts?.[account.id] ?? {};
  return {
    id: account.id,
    email: account.email,
    display_name: account.display_name,
    provider: account.provider,
    username: account.username,
    imap: account.imap,
    smtp: account.smtp,
    enabled: account.enabled !== false,
    has_auth: Boolean(account.auth_sealed),
    last_sync_at: status.last_sync_at ?? null,
    last_error: status.last_error ?? null,
    new_count: status.new_count ?? 0
  };
}

// Build a validated account record from user input; returns { account, secretChanged, endpointChanged }.
export async function buildAccount(input, existing) {
  const email = String(input?.email ?? existing?.email ?? "").trim().toLowerCase();
  if (!isAddress(email)) throw new MailError("MAIL_INVALID_INPUT", "email");
  const providerId = input?.provider || existing?.provider || detectProvider(email)?.id || "custom";
  const preset = findProvider(providerId);
  if (!preset) throw new MailError("MAIL_INVALID_INPUT", "provider");
  if (preset.oauth_only) throw new MailError("MAIL_OAUTH_REQUIRED", `${preset.id} requires OAuth sign-in`);
  const pick = (side) => {
    const given = input?.[side];
    const base = existing?.provider === providerId && existing?.[side] ? existing[side] : preset[side];
    return assertEndpoint({ ...base, ...(given ?? {}) }, side.toUpperCase());
  };
  const imap = pick("imap");
  const smtp = pick("smtp");
  const secret = typeof input?.password === "string" ? input.password.trim() : "";
  if (!secret && !existing?.auth_sealed) throw new MailError("MAIL_INVALID_INPUT", "authorization code required");
  const account = {
    id: existing?.id ?? `acc_${crypto.randomBytes(6).toString("hex")}`,
    email,
    display_name: String(input?.display_name ?? existing?.display_name ?? "").trim().slice(0, 80),
    provider: providerId,
    username: String(input?.username || existing?.username || email).trim(),
    imap,
    smtp,
    enabled: input?.enabled ?? existing?.enabled ?? true,
    auth_sealed: existing?.auth_sealed ?? null,
    created_at: existing?.created_at ?? Date.now()
  };
  const endpointChanged = !existing || existing.email !== email || existing.username !== account.username
    || JSON.stringify(existing.imap) !== JSON.stringify(imap);
  return { account, secret, endpointChanged };
}

export async function sealSecret(account, secret) {
  account.auth_sealed = await protectSecret(secret, account.id);
}

// 删除账号时一并清掉钥匙串里的授权码（只有 macOS 有，其它平台无事可做）。
export const forgetAccountSecret = (account) => forgetSecret(account?.auth_sealed);

async function credentials(account, override) {
  return { username: account.username, secret: override || (await revealSecret(account.auth_sealed)) };
}

const tagSide = (side, error) => {
  if (error instanceof MailError) {
    const detail = error.message.slice(error.code.length + 1);
    return new MailError(error.code, `${side} ${detail}`.trim());
  }
  return new MailError("MAIL_PROTOCOL_ERROR", `${side}`);
};

export async function withImap(account, fn, { secret } = {}) {
  const auth = await credentials(account, secret);
  let client;
  try {
    client = await ImapClient.connect(account.imap);
    await client.login(auth.username, auth.secret);
    const box = await client.select("INBOX");
    const result = await fn(client, box);
    await client.logout();
    return result;
  } catch (error) {
    client?.close();
    throw tagSide("IMAP", error);
  }
}

export async function verifyAccount(account, secret) {
  const auth = await credentials(account, secret);
  const result = { imap: { ok: true }, smtp: { ok: true } };
  try {
    await withImap(account, async () => null, { secret: auth.secret });
  } catch (error) {
    result.imap = { ok: false, error: error.message };
  }
  try {
    await verifySmtp(account.smtp, auth);
  } catch (error) {
    result.smtp = { ok: false, error: tagSide("SMTP", error).message };
  }
  return result;
}

export async function smtpSend(account, envelope, raw) {
  const auth = await credentials(account);
  try {
    return await sendMail(account.smtp, auth, envelope, raw);
  } catch (error) {
    throw tagSide("SMTP", error);
  }
}
