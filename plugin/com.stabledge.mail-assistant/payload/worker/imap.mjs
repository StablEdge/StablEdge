// Minimal IMAP4rev1 client: LOGIN, ID, SELECT, UID SEARCH/FETCH/STORE/EXPUNGE.
import { Connection } from "./conn.mjs";
import { MailError } from "./errors.mjs";

class Literal {
  constructor(data) {
    this.data = data;
  }
}

const unitText = (unit) => unit.filter((part) => typeof part === "string").join("");

export function quote(value) {
  const text = String(value ?? "");
  if (/^[\x20-\x7e]*$/.test(text)) return `"${text.replace(/(["\\])/g, "\\$1")}"`;
  return new Literal(Buffer.from(text, "utf8"));
}

// Tokenize a response unit into atoms / strings / literals / nested lists.
export function parseUnit(unit) {
  const tokens = [];
  for (const part of unit) {
    if (part instanceof Literal) {
      tokens.push({ lit: part.data });
      continue;
    }
    let i = 0;
    while (i < part.length) {
      const ch = part[i];
      if (ch === " ") {
        i += 1;
      } else if (ch === "(" || ch === ")") {
        tokens.push(ch);
        i += 1;
      } else if (ch === '"') {
        let value = "";
        i += 1;
        while (i < part.length && part[i] !== '"') {
          if (part[i] === "\\") i += 1;
          value += part[i] ?? "";
          i += 1;
        }
        i += 1;
        tokens.push({ str: value });
      } else {
        let value = "";
        let depth = 0;
        while (i < part.length) {
          const c = part[i];
          if (c === "[") depth += 1;
          if (c === "]") depth -= 1;
          if (depth <= 0 && (c === " " || c === "(" || c === ")")) break;
          value += c;
          i += 1;
        }
        tokens.push({ atom: value });
      }
    }
  }
  let position = 0;
  const readList = () => {
    const list = [];
    while (position < tokens.length) {
      const token = tokens[position++];
      if (token === "(") list.push(readList());
      else if (token === ")") return list;
      else list.push(token);
    }
    return list;
  };
  return readList();
}

const valueOf = (token) => {
  if (Array.isArray(token)) return token.map(valueOf);
  if (token?.lit) return token.lit;
  if (token?.str !== undefined) return token.str;
  if (token?.atom?.toUpperCase() === "NIL") return null;
  return token?.atom ?? null;
};

function parseFetch(unit) {
  const tokens = parseUnit(unit);
  // ["*", seq, "FETCH", [k, v, k, v...]]
  if (tokens.length < 4 || tokens[2]?.atom?.toUpperCase() !== "FETCH" || !Array.isArray(tokens[3])) return null;
  const record = { seq: Number(tokens[1].atom) };
  const items = tokens[3];
  for (let i = 0; i + 1 < items.length; i += 2) {
    const key = String(items[i].atom ?? "").toUpperCase().replace(/<\d+>$/, "").replace(".PEEK", "");
    record[key] = valueOf(items[i + 1]);
  }
  if (record.UID !== undefined) record.UID = Number(record.UID);
  if (record["RFC822.SIZE"] !== undefined) record["RFC822.SIZE"] = Number(record["RFC822.SIZE"]);
  return record;
}

export function uidSet(uids) {
  const sorted = [...new Set(uids.map(Number))].filter((n) => n > 0).sort((a, b) => a - b);
  const ranges = [];
  for (const uid of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && uid === last[1] + 1) last[1] = uid;
    else ranges.push([uid, uid]);
  }
  return ranges.map(([a, b]) => (a === b ? `${a}` : `${a}:${b}`)).join(",");
}

export class ImapClient {
  constructor(conn) {
    this.conn = conn;
    this.seq = 0;
    this.capabilities = new Set();
  }

  static async connect(endpoint, { timeoutMs = 25000 } = {}) {
    const conn = await Connection.open(
      { ...endpoint, secure: endpoint.secure === "tls" ? "tls" : "plain" },
      timeoutMs
    );
    const client = new ImapClient(conn);
    try {
      const greeting = unitText(await client.readUnit());
      if (/^\* BYE/i.test(greeting)) throw new MailError("MAIL_CONNECT_FAILED", greeting.slice(0, 120));
      client.readCapabilities(greeting);
      if (endpoint.secure === "starttls") {
        await client.command(["STARTTLS"]);
        await conn.upgradeTls();
        client.capabilities.clear();
      }
      if (!client.capabilities.size) await client.capability();
      return client;
    } catch (error) {
      conn.close();
      throw error;
    }
  }

  readCapabilities(text) {
    const match = /\[CAPABILITY ([^\]]+)\]/i.exec(text) ?? /^\* CAPABILITY (.+)$/i.exec(text);
    if (match) this.capabilities = new Set(match[1].toUpperCase().split(/\s+/));
  }

  has(capability) {
    return this.capabilities.has(capability.toUpperCase());
  }

  async readUnit() {
    const parts = [];
    for (;;) {
      const line = await this.conn.readLine();
      const match = /\{(\d+)\+?\}$/.exec(line);
      if (!match) {
        parts.push(line);
        return parts;
      }
      parts.push(line.slice(0, match.index));
      parts.push(new Literal(await this.conn.readBytes(Number(match[1]))));
    }
  }

  async command(pieces, { errorCode = "MAIL_PROTOCOL_ERROR" } = {}) {
    const tag = `A${++this.seq}`;
    const untagged = [];
    const finish = (unit) => {
      const text = unitText(unit);
      const status = text.slice(tag.length + 1, tag.length + 3).toUpperCase();
      if (status !== "OK") {
        throw new MailError(errorCode, text.slice(tag.length + 1).slice(0, 200));
      }
      this.readCapabilities(text);
      return { untagged, text };
    };
    let pending = `${tag} `;
    for (const piece of pieces) {
      if (!(piece instanceof Literal)) {
        pending += piece;
        continue;
      }
      const nonSync = this.has("LITERAL+");
      this.conn.write(`${pending}{${piece.data.length}${nonSync ? "+" : ""}}\r\n`);
      pending = "";
      if (!nonSync) {
        for (;;) {
          const unit = await this.readUnit();
          const text = unitText(unit);
          if (text.startsWith("+")) break;
          if (text.startsWith(`${tag} `)) return finish(unit);
          untagged.push(unit);
        }
      }
      this.conn.write(piece.data);
    }
    this.conn.write(`${pending}\r\n`);
    for (;;) {
      const unit = await this.readUnit();
      const text = unitText(unit);
      if (text.startsWith(`${tag} `)) return finish(unit);
      if (text.startsWith("+")) continue;
      untagged.push(unit);
    }
  }

  async capability() {
    const { untagged } = await this.command(["CAPABILITY"]);
    for (const unit of untagged) this.readCapabilities(unitText(unit));
  }

  async login(username, secret) {
    if (this.has("LOGINDISABLED")) throw new MailError("MAIL_AUTH_FAILED", "server disabled LOGIN");
    const result = await this.command(["LOGIN ", quote(username), " ", quote(secret)], { errorCode: "MAIL_AUTH_FAILED" });
    if (!/\[CAPABILITY /i.test(result.text)) await this.capability().catch(() => {});
    // Some providers (for example NetEase) reject SELECT from clients that never sent ID.
    if (this.has("ID")) {
      await this.command(['ID ("name" "StablEdge Mail Assistant" "version" "0.1.0" "vendor" "StablEdge")']).catch(() => {});
    }
  }

  async select(mailbox = "INBOX") {
    const { untagged } = await this.command(["SELECT ", quote(mailbox)], { errorCode: "MAIL_MAILBOX_FAILED" });
    const box = { exists: 0, uidvalidity: null, uidnext: null };
    for (const unit of untagged) {
      const text = unitText(unit);
      let match = /^\* (\d+) EXISTS/i.exec(text);
      if (match) box.exists = Number(match[1]);
      match = /\[UIDVALIDITY (\d+)\]/i.exec(text);
      if (match) box.uidvalidity = Number(match[1]);
      match = /\[UIDNEXT (\d+)\]/i.exec(text);
      if (match) box.uidnext = Number(match[1]);
    }
    return box;
  }

  async uidSearch(criteria) {
    const { untagged } = await this.command([`UID SEARCH ${criteria}`]);
    const uids = [];
    for (const unit of untagged) {
      const match = /^\* SEARCH ?(.*)$/i.exec(unitText(unit));
      if (match) uids.push(...match[1].trim().split(/\s+/).filter(Boolean).map(Number));
    }
    return uids.filter((n) => Number.isFinite(n));
  }

  async fetch(set, items, { uid = true } = {}) {
    if (!set) return [];
    const { untagged } = await this.command([`${uid ? "UID " : ""}FETCH ${set} (${items})`]);
    return untagged.map(parseFetch).filter((record) => record && (!uid || record.UID));
  }

  async store(uids, operation, flags) {
    if (!uids.length) return;
    await this.command([`UID STORE ${uidSet(uids)} ${operation} (${flags})`]);
  }

  async remove(uids) {
    if (!uids.length) return;
    await this.store(uids, "+FLAGS.SILENT", "\\Seen \\Deleted");
    if (this.has("UIDPLUS")) await this.command([`UID EXPUNGE ${uidSet(uids)}`]);
  }

  async logout() {
    try {
      await this.command(["LOGOUT"]);
    } catch {
      // ignore: connection is closed afterwards anyway
    }
    this.conn.close();
  }

  close() {
    this.conn.close();
  }
}
