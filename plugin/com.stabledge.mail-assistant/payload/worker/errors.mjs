// Stable error type: message is "CODE:detail" so the UI and Agent can branch on the prefix.
export class MailError extends Error {
  constructor(code, detail = "") {
    const text = String(detail ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    super(text ? `${code}:${text}` : code);
    this.code = code;
  }
}

export function fail(code, detail) {
  throw new MailError(code, detail);
}

// Map low-level socket / TLS errors onto stable codes without leaking credentials.
export function toMailError(error, fallback = "MAIL_PROTOCOL_ERROR") {
  if (error instanceof MailError) return error;
  const code = error?.code ?? "";
  const message = String(error?.message ?? error ?? "");
  if (["ENOTFOUND", "EAI_AGAIN"].includes(code)) return new MailError("MAIL_CONNECT_FAILED", `DNS ${code}`);
  if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"].includes(code)) {
    return new MailError("MAIL_CONNECT_FAILED", code);
  }
  if (code === "ETIMEDOUT" || code === "MAIL_TIMEOUT") return new MailError("MAIL_TIMEOUT", message);
  if (/certificate|self[- ]signed|SSL|TLS|ERR_SSL/i.test(code + message)) {
    return new MailError("MAIL_TLS_FAILED", code || message);
  }
  return new MailError(fallback, message);
}
