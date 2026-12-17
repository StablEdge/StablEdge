// Minimal MIME parsing (RFC 5322 / 2045 / 2047 / 2231) and message building.
import crypto from "node:crypto";

const CHARSET_ALIASES = {
  gb2312: "gb18030", gbk: "gb18030", "x-gbk": "gb18030", cp936: "gb18030", "gb_2312-80": "gb18030",
  utf8: "utf-8", "utf-7": "utf-8", "unicode-1-1-utf-7": "utf-8", "ks_c_5601-1987": "euc-kr",
  ascii: "utf-8", "us-ascii": "utf-8", "ansi_x3.4-1968": "utf-8", latin1: "iso-8859-1"
};

export function decodeCharset(bytes, charset) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  let name = String(charset ?? "").trim().replace(/^["']|["']$/g, "").toLowerCase();
  if (!name) return decodeUnknown(buf);
  name = CHARSET_ALIASES[name] ?? name;
  try {
    return new TextDecoder(name).decode(buf);
  } catch {
    return decodeUnknown(buf);
  }
}

// No declared charset: prefer strict UTF-8, otherwise GB18030 (covers raw GBK headers).
function decodeUnknown(buf) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("gb18030").decode(buf);
  }
}

function qDecodeBytes(text, underscoreIsSpace) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "=" && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      out.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch === "_" && underscoreIsSpace) out.push(32);
    else out.push(text.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

const WORD = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;

export function decodeWords(value) {
  if (!value) return "";
  const text = String(value).replace(/(\?=)\s+(?==\?)/g, "$1");
  return text.replace(/(?:=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)+/g, (run) => {
    let out = "";
    let charset = null;
    let chunks = [];
    const flush = () => {
      if (chunks.length) out += decodeCharset(Buffer.concat(chunks), charset);
      chunks = [];
    };
    for (const match of run.matchAll(WORD)) {
      const cs = match[1].split("*")[0].toLowerCase();
      const data = match[2].toUpperCase() === "B"
        ? Buffer.from(match[3], "base64")
        : qDecodeBytes(match[3], true);
      if (cs !== charset) flush();
      charset = cs;
      chunks.push(data);
    }
    flush();
    return out;
  });
}

export function splitHeadBody(buf) {
  let index = buf.indexOf("\r\n\r\n");
  let gap = 4;
  const lf = buf.indexOf("\n\n");
  if (lf !== -1 && (index === -1 || lf < index)) {
    index = lf;
    gap = 2;
  }
  if (index === -1) return { head: buf, body: Buffer.alloc(0) };
  return { head: buf.subarray(0, index), body: buf.subarray(index + gap) };
}

export function parseHeaders(headBuf) {
  const text = decodeCharset(headBuf, "").replace(/\r?\n(?=[ \t])/g, "");
  const list = [];
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    list.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return {
    list,
    get: (name) => list.find((item) => item.name === name)?.value ?? "",
    all: (name) => list.filter((item) => item.name === name).map((item) => item.value)
  };
}

function splitOutsideQuotes(value, separator) {
  const parts = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  let comment = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "\\" && quoted) {
      current += ch + (value[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (ch === '"' && !comment) quoted = !quoted;
    else if (!quoted && ch === "<") angle += 1;
    else if (!quoted && ch === ">") angle = Math.max(0, angle - 1);
    else if (!quoted && ch === "(") comment += 1;
    else if (!quoted && ch === ")") comment = Math.max(0, comment - 1);
    if (ch === separator && !quoted && !angle && !comment) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return parts;
}

const unquote = (value) => {
  const text = String(value ?? "").trim();
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return text;
};

export function parseParams(header) {
  const [main, ...rest] = splitOutsideQuotes(String(header ?? ""), ";");
  const params = {};
  const extended = {};
  for (const raw of rest) {
    const eq = raw.indexOf("=");
    if (eq === -1) continue;
    const key = raw.slice(0, eq).trim().toLowerCase();
    const value = unquote(raw.slice(eq + 1));
    const match = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(key);
    if (!match) continue;
    const [, name, index, star] = match;
    if (index === undefined && !star) params[name] = decodeWords(value);
    else (extended[name] ??= []).push({ index: Number(index ?? 0), value, encoded: Boolean(star) });
  }
  for (const [name, pieces] of Object.entries(extended)) {
    pieces.sort((a, b) => a.index - b.index);
    let charset = "utf-8";
    const bytes = [];
    pieces.forEach((piece, position) => {
      let value = piece.value;
      if (piece.encoded && position === 0) {
        const match = /^([^']*)'[^']*'(.*)$/.exec(value);
        if (match) {
          charset = match[1] || charset;
          value = match[2];
        }
      }
      bytes.push(piece.encoded ? Buffer.from(value.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1") : Buffer.from(value, "utf8"));
    });
    params[name] = decodeCharset(Buffer.concat(bytes), charset);
  }
  return { value: main.trim().toLowerCase(), params };
}

export function parseAddressList(value) {
  const result = [];
  const text = String(value ?? "").replace(/^[^"<,]*?:(?=.*;\s*$)/, "").replace(/;\s*$/, "");
  for (const part of splitOutsideQuotes(text, ",")) {
    const item = part.trim();
    if (!item) continue;
    const angle = /<([^>]*)>/.exec(item);
    if (angle) {
      const name = unquote(item.slice(0, angle.index).trim());
      result.push({ name: decodeWords(name).trim(), address: angle[1].trim().toLowerCase() });
    } else {
      const comment = /\(([^)]*)\)/.exec(item);
      const address = item.replace(/\([^)]*\)/g, "").trim().toLowerCase();
      if (address.includes("@")) result.push({ name: decodeWords(comment?.[1] ?? "").trim(), address });
    }
  }
  return result;
}

function decodeTransfer(body, encoding) {
  const kind = String(encoding ?? "").trim().toLowerCase();
  if (kind === "base64") return Buffer.from(body.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  if (kind === "quoted-printable") {
    const text = body.toString("latin1").replace(/[ \t]+(?=\r?\n)/g, "").replace(/=\r?\n/g, "");
    return qDecodeBytes(text, false);
  }
  return body;
}

function findDelimiter(buf, delimiter, from) {
  let index = buf.indexOf(delimiter, from);
  while (index !== -1 && index > 0 && buf[index - 1] !== 10) index = buf.indexOf(delimiter, index + 1);
  return index;
}

function splitMultipart(body, boundary) {
  const delimiter = Buffer.from(`--${boundary}`, "latin1");
  const parts = [];
  let index = findDelimiter(body, delimiter, 0);
  while (index !== -1) {
    const after = index + delimiter.length;
    if (body[after] === 45 && body[after + 1] === 45) break;
    const lineEnd = body.indexOf(10, after);
    if (lineEnd === -1) break;
    const start = lineEnd + 1;
    const next = findDelimiter(body, delimiter, start);
    let end = next === -1 ? body.length : next;
    if (next !== -1) {
      if (body[end - 1] === 10) end -= 1;
      if (body[end - 1] === 13) end -= 1;
    }
    parts.push(body.subarray(start, Math.max(start, end)));
    index = next;
  }
  return parts;
}

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<(script|style|head|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote|section|article)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*|#39);/gi, (all, name) => {
      const key = name.toLowerCase();
      if (key.startsWith("#x")) return String.fromCodePoint(parseInt(key.slice(2), 16) || 32);
      if (key.startsWith("#") && key !== "#39") return String.fromCodePoint(Number(key.slice(1)) || 32);
      return ENTITIES[key] ?? all;
    })
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function walk(buf, out, depth) {
  const { head, body } = splitHeadBody(buf);
  const headers = parseHeaders(head);
  const type = parseParams(headers.get("content-type") || "text/plain");
  const disposition = parseParams(headers.get("content-disposition"));
  const filename = disposition.params.filename || type.params.name || "";
  if (type.value.startsWith("multipart/") && type.params.boundary && depth < 12) {
    for (const part of splitMultipart(body, type.params.boundary)) walk(part, out, depth + 1);
    return;
  }
  const isAttachment = disposition.value === "attachment" || Boolean(filename)
    || !(type.value.startsWith("text/") || type.value === "");
  const data = decodeTransfer(body, headers.get("content-transfer-encoding"));
  if (isAttachment) {
    out.attachments.push({ filename: filename || type.value, content_type: type.value, size: data.length });
    return;
  }
  if (type.value === "text/html") out.html.push(decodeCharset(data, type.params.charset));
  else out.text.push(decodeCharset(data, type.params.charset));
}

export function parseMessage(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ""), "utf8");
  const { head } = splitHeadBody(buf);
  const headers = parseHeaders(head);
  const out = { text: [], html: [], attachments: [] };
  walk(buf, out, 0);
  const html = out.html.join("\n");
  const text = out.text.join("\n").trim() || htmlToText(html);
  const date = Date.parse(headers.get("date"));
  const refs = `${headers.get("references")} ${headers.get("in-reply-to")}`.match(/<[^>]+>/g) ?? [];
  return {
    subject: decodeWords(headers.get("subject")).replace(/\s+/g, " ").trim(),
    from: parseAddressList(headers.get("from"))[0] ?? { name: "", address: "" },
    reply_to: parseAddressList(headers.get("reply-to")),
    to: parseAddressList(headers.get("to")),
    cc: parseAddressList(headers.get("cc")),
    date: Number.isFinite(date) ? date : null,
    message_id: (headers.get("message-id").match(/<[^>]+>/) ?? [""])[0],
    references: [...new Set(refs)],
    text,
    has_html: Boolean(html),
    attachments: out.attachments,
    auto: {
      auto_submitted: headers.get("auto-submitted").toLowerCase(),
      precedence: headers.get("precedence").toLowerCase(),
      list: Boolean(headers.get("list-id") || headers.get("list-unsubscribe")),
      suppress: headers.get("x-auto-response-suppress").toLowerCase(),
      return_path: headers.get("return-path")
    }
  };
}

// ---- building ----

const ASCII = /^[\x20-\x7e]*$/;

export function encodeWord(value) {
  const text = String(value ?? "");
  if (ASCII.test(text)) return text;
  const words = [];
  let current = "";
  for (const ch of text) {
    if (Buffer.byteLength(current + ch) > 45) {
      words.push(current);
      current = "";
    }
    current += ch;
  }
  if (current) words.push(current);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`).join("\r\n ");
}

export function formatAddress({ name, address }) {
  if (!name) return `<${address}>`;
  const display = ASCII.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}"` : encodeWord(name);
  return `${display} <${address}>`;
}

export function formatDate(date = new Date()) {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${days[date.getDay()]}, ${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} `
    + `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

const wrap76 = (base64) => base64.replace(/.{1,76}/g, "$&\r\n");
const normalizeNewlines = (text) => String(text ?? "").replace(/\r?\n/g, "\r\n");

export function buildMessage(options) {
  const domain = String(options.from.address).split("@")[1] || "localhost";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const headers = [
    `From: ${formatAddress(options.from)}`,
    `To: ${options.to.map(formatAddress).join(",\r\n ")}`
  ];
  if (options.cc?.length) headers.push(`Cc: ${options.cc.map(formatAddress).join(",\r\n ")}`);
  headers.push(
    `Subject: ${encodeWord(options.subject ?? "")}`,
    `Date: ${formatDate(options.date ?? new Date())}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0"
  );
  if (options.in_reply_to) headers.push(`In-Reply-To: ${options.in_reply_to}`);
  if (options.references?.length) headers.push(`References: ${options.references.join("\r\n ")}`);
  for (const [name, value] of Object.entries(options.extra_headers ?? {})) headers.push(`${name}: ${value}`);
  headers.push("X-Mailer: StablEdge Mail Assistant");
  const textPart = wrap76(Buffer.from(normalizeNewlines(options.text), "utf8").toString("base64"));
  let body;
  if (options.html) {
    const boundary = `=_se_${crypto.randomBytes(12).toString("hex")}`;
    const htmlPart = wrap76(Buffer.from(normalizeNewlines(options.html), "utf8").toString("base64"));
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${textPart}`
      + `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${htmlPart}`
      + `--${boundary}--\r\n`;
  } else {
    headers.push("Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64");
    body = textPart;
  }
  return { raw: Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}`, "utf8"), message_id: messageId };
}
