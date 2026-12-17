const LOSSY_TEXT_PATTERN = /\uFFFD|\?{2,}/;

export function escapeNonAsciiJson(text) {
  let escaped = "";
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    escaped += codeUnit <= 0x7f ? text[index] : `\\u${codeUnit.toString(16).padStart(4, "0")}`;
  }
  return escaped;
}

export function isAsciiText(text) {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0x7f) return false;
  }
  return true;
}

export function corruptedLocalizedTextPaths(manifest) {
  const candidates = [
    ["display_name", manifest?.display_name],
    ["description", manifest?.description],
  ];
  for (const [index, language] of (manifest?.i18n?.languages ?? []).entries()) {
    const prefix = `i18n.languages[${index}]`;
    candidates.push(
      [`${prefix}.label`, language?.label],
      [`${prefix}.display_name`, language?.display_name],
      [`${prefix}.description`, language?.description],
    );
    for (const [workspaceId, workspace] of Object.entries(language?.workspaces ?? {})) {
      candidates.push([`${prefix}.workspaces.${workspaceId}.title`, workspace?.title]);
    }
  }
  return candidates
    .filter(([, value]) => typeof value === "string" && LOSSY_TEXT_PATTERN.test(value))
    .map(([path]) => path);
}

export function isIgnoredPayloadArtifact(path) {
  const normalized = String(path).replaceAll("\\", "/");
  return normalized.split("/").includes("__pycache__") || normalized.endsWith(".pyc");
}
