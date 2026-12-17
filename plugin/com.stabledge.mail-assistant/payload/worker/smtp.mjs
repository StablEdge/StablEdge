// Minimal ESMTP client: implicit TLS (465) or STARTTLS (587/25), AUTH PLAIN/LOGIN, one message per session.
import { Connection } from "./conn.mjs";
import { MailError } from "./errors.mjs";

class SmtpSession {
  constructor(conn) {
    this.conn = conn;
    this.extensions = new Map();
  }

  async reply() {
    const lines = [];
    for (;;) {
      const line = await this.conn.readLine();
      lines.push(line);
      if (!/^\d{3}-/.test(line)) break;
    }
    const last = lines[lines.length - 1];
    return { code: Number(last.slice(0, 3)), lines: lines.map((line) => line.slice(4)), text: lines.join(" ").slice(0, 300) };
  }

  async send(line, expected, errorCode = "MAIL_SMTP_REJECTED") {
    this.conn.write(`${line}\r\n`);
    const response = await this.reply();
    if (!expected.includes(response.code)) throw new MailError(errorCode, response.text);
    return response;
  }

  async ehlo() {
    const response = await this.send("EHLO localhost", [250]).catch(async () => this.send("HELO localhost", [250]));
    this.extensions = new Map();
    for (const line of response.lines.slice(1)) {
      const [name, ...rest] = line.trim().split(/[\s=]+/);
      const key = name.toUpperCase();
      const previous = this.extensions.get(key);
      this.extensions.set(key, `${previous ? `${previous} ` : ""}${rest.join(" ").toUpperCase()}`);
    }
  }

  authMechanisms() {
    return new Set(`${this.extensions.get("AUTH") ?? ""}`.split(/\s+/).filter(Boolean));
  }
}

export async function openSmtp(endpoint, { username, secret }, { timeoutMs = 25000 } = {}) {
  const conn = await Connection.open({ ...endpoint, secure: endpoint.secure === "tls" ? "tls" : "plain" }, timeoutMs);
  const session = new SmtpSession(conn);
  try {
    const greeting = await session.reply();
    if (greeting.code !== 220) throw new MailError("MAIL_CONNECT_FAILED", greeting.text);
    await session.ehlo();
    if (endpoint.secure === "starttls") {
      if (!session.extensions.has("STARTTLS")) throw new MailError("MAIL_TLS_FAILED", "server does not offer STARTTLS");
      await session.send("STARTTLS", [220], "MAIL_TLS_FAILED");
      await conn.upgradeTls();
      await session.ehlo();
    }
    const mechanisms = session.authMechanisms();
    if (mechanisms.has("PLAIN")) {
      const token = Buffer.from(`\u0000${username}\u0000${secret}`, "utf8").toString("base64");
      await session.send(`AUTH PLAIN ${token}`, [235], "MAIL_AUTH_FAILED");
    } else if (mechanisms.has("LOGIN")) {
      await session.send("AUTH LOGIN", [334], "MAIL_AUTH_FAILED");
      await session.send(Buffer.from(username, "utf8").toString("base64"), [334], "MAIL_AUTH_FAILED");
      await session.send(Buffer.from(secret, "utf8").toString("base64"), [235], "MAIL_AUTH_FAILED");
    } else if (mechanisms.size) {
      throw new MailError("MAIL_OAUTH_REQUIRED", `server offers only ${[...mechanisms].join(" ")}`);
    } else {
      throw new MailError("MAIL_AUTH_FAILED", "server offers no AUTH mechanism");
    }
    return session;
  } catch (error) {
    conn.close();
    throw error;
  }
}

export function dotStuff(raw) {
  const text = raw.toString("latin1").replace(/\r?\n/g, "\r\n");
  const stuffed = text.replace(/^\./gm, "..");
  return Buffer.from(stuffed.endsWith("\r\n") ? stuffed : `${stuffed}\r\n`, "latin1");
}

export async function sendMail(endpoint, auth, envelope, raw, options = {}) {
  const session = await openSmtp(endpoint, auth, options);
  try {
    await session.send(`MAIL FROM:<${envelope.from}>`, [250]);
    const accepted = [];
    const rejected = [];
    for (const recipient of envelope.to) {
      session.conn.write(`RCPT TO:<${recipient}>\r\n`);
      const response = await session.reply();
      if (response.code === 250 || response.code === 251) accepted.push(recipient);
      else rejected.push({ address: recipient, reason: response.text });
    }
    if (!accepted.length) {
      throw new MailError("MAIL_RECIPIENT_REJECTED", rejected.map((item) => item.reason).join("; "));
    }
    await session.send("DATA", [354]);
    session.conn.write(dotStuff(raw));
    session.conn.write(".\r\n");
    const done = await session.reply();
    if (done.code !== 250) throw new MailError("MAIL_SMTP_REJECTED", done.text);
    await session.send("QUIT", [221]).catch(() => {});
    return { accepted, rejected };
  } finally {
    session.conn.close();
  }
}

export async function verifySmtp(endpoint, auth, options = {}) {
  const session = await openSmtp(endpoint, auth, options);
  await session.send("QUIT", [221]).catch(() => {});
  session.conn.close();
}
