const LEADING_QUOTE_RE = /^\s*\{quote\}([\s\S]*?)\{\/quote\}\s*/;

export function splitLeadingQuoteBlock(text: string): { quote: string; rest: string } {
  const value = String(text || "");
  const match = value.match(LEADING_QUOTE_RE);
  if (!match) return { quote: "", rest: value };
  return {
    quote: String(match[1] || "").trim(),
    rest: value.slice(match[0].length),
  };
}

export function wrapQuoteMarker(text: string): string {
  const trimmed = String(text || "").trim();
  return trimmed ? `{quote}${trimmed}{/quote}\n` : "";
}

export function stripThinkBlocks(text: string): string {
  return String(text || "")
    .replace(/<think[\s\S]*?<\/think>/gi, "")
    .trim();
}

export async function copyText(text: string): Promise<boolean> {
  const value = String(text ?? "");
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback below covers non-secure webviews / older clipboard implementations.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
