/**
 * 主题包里的多语言文本（`name` / `description` 是 `{ 语言: 文本 }`）按界面语言取一条。
 * 找不到当前语言时依次退到同语种（`zh-TW` → `zh`）、中文、英文、任意一条。
 */
const FALLBACK_LOCALES = ["zh-CN", "zh", "en-US", "en"] as const;

export function pickLocalizedText(
  map: Partial<Record<string, string>> | null | undefined,
  language: string,
  fallback = "",
): string {
  if (!map) return fallback;
  const base = language.split("-")[0];
  const candidates = [language, base, ...FALLBACK_LOCALES];
  for (const key of candidates) {
    const value = map[key];
    if (value) return value;
  }
  const first = Object.values(map).find((value): value is string => !!value);
  return first ?? fallback;
}

/** 内联预览图（base64）转成本地 blob 地址；调用方负责 revoke。 */
export function inlineImageUrl(image: { mime: string; base64: string } | null): string | null {
  if (!image || typeof atob === "undefined") return null;
  try {
    const binary = atob(image.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: image.mime }));
  } catch {
    return null;
  }
}
