import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
  LOCALE_TAG_PATTERN,
  PLUGIN_DESCRIPTION_MAX_CHARS,
  PLUGIN_DISPLAY_NAME_MAX_CHARS,
  PLUGIN_I18N_LABEL_MAX_CHARS,
  PLUGIN_ICON_MAX_BYTES,
  PLUGIN_ICON_MEDIA_TYPE,
  PLUGIN_ICON_PIXEL_SIZE,
  PLUGIN_ICON_PNG_MAGIC,
  PLUGIN_TYPES,
  PLUGIN_UI_KEYS,
  PLUGIN_UI_THEMES,
  UI_CATALOG_PATH_PATTERN,
} from "./plugin-display-constants.mjs";
import { corruptedLocalizedTextPaths, isIgnoredPayloadArtifact } from "./plugin-text-integrity.mjs";
import { validateChatChipReferences, validateStarterViews } from "./plugin-manifest-chat-chips.mjs";
import { canTargetHost, contributionCount } from "./plugin-manifest-contributions.mjs";
import { validateHostOnlyMethods } from "./plugin-manifest-host-only.mjs";
import { validateWebPermissions, validateWebWindow } from "./plugin-manifest-window-web.mjs";
import { validateWindowLaunch } from "./plugin-manifest-window-launch.mjs";
import { lintPluginUiColors } from "./plugin-ui-color-lint.mjs";

const PNG_MAGIC = Buffer.from(PLUGIN_ICON_PNG_MAGIC);
/** net.local 只放宽这些联网权限的目标地址；与 Rust permission_scope.rs 的配对规则一致。 */
const NET_LOCAL_PAIRED_PERMISSIONS = ["net.fetch", "events.connect"];
/** 与 Rust `validate_v3` 一致：一个插件至多贡献 1 个 Skill。 */
const MAX_PLUGIN_SKILLS = 1;

const root = resolve(process.argv[2] ?? ".");
const errors = [];
/** 非阻断告警（如 UI 裸颜色）；不影响 valid 与退出码。 */
const warnings = [];
const fail = (code, path, message) => errors.push({ code, path, message });
let manifest;
try {
  manifest = JSON.parse(await readFile(resolve(root, "plugin.json"), "utf8"));
} catch (error) {
  fail("PLUGIN_MANIFEST_INVALID", "plugin.json", String(error));
}

const safePackagePath = (file) =>
  typeof file === "string" &&
  file.startsWith("payload/") &&
  !file.includes("\\") &&
  !file.split("/").includes("..");

async function payloadFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    const key = relative(root, path).replaceAll("\\", "/");
    if (isIgnoredPayloadArtifact(key)) continue;
    if (entry.isSymbolicLink()) {
      fail("PLUGIN_SYMBOLIC_LINK_FORBIDDEN", key, "Symbolic links are forbidden");
    } else if (entry.isDirectory()) {
      files.push(...(await payloadFiles(path)));
    } else if (entry.isFile()) {
      files.push(key);
    }
  }
  return files;
}

if (manifest) {
  for (const path of corruptedLocalizedTextPaths(manifest)) {
    fail(
      "PLUGIN_I18N_INVALID",
      path,
      "Localized text contains replacement characters or repeated question marks",
    );
  }
  if (![2, 3].includes(manifest.schema_version)) {
    fail(
      "PLUGIN_SCHEMA_UNSUPPORTED",
      "schema_version",
      "Workspace plugins require schema v2 or v3",
    );
  }
  validateUiSettings(manifest, fail);
  const capabilities = new Set(manifest.capabilities ?? []);
  const known = new Set([
    "knowledge_provider",
    "fs.read_source",
    "net.request",
    "ui.workspace",
    "agent.events",
    "agent.context",
    "storage.kv",
  ]);
  for (const capability of capabilities) {
    if (!known.has(capability)) {
      fail("PLUGIN_CAPABILITY_UNKNOWN", "capabilities", `Unknown capability: ${capability}`);
    }
  }
  if (manifest.schema_version === 2) {
    if (!capabilities.has("ui.workspace") || !Array.isArray(manifest.workspaces)) {
      fail("PLUGIN_WORKSPACE_MISSING", "workspaces", "ui.workspace requires workspaces");
    }
    const skillEntrypoint = manifest.agent_integration?.skill_entrypoint;
    if (
      capabilities.has("agent.context") !== Boolean(manifest.agent_integration) ||
      (manifest.agent_integration && skillEntrypoint !== "payload/agent/SKILL.md")
    ) {
      fail(
        "PLUGIN_AGENT_INTEGRATION_INVALID",
        "agent_integration",
        "agent.context requires payload/agent/SKILL.md",
      );
    }
  }

  const workspaces =
    manifest.schema_version === 3
      ? (manifest.contributions?.workspaces ?? [])
      : manifest.workspaces;
  if (manifest.schema_version === 2 && (!Array.isArray(workspaces) || workspaces.length === 0)) {
    fail("PLUGIN_WORKSPACE_MISSING", "workspaces", "At least one workspace is required");
  }
  const topbarSurfaces =
    manifest.schema_version === 3
      ? (manifest.contributions?.topbar_items ?? []).filter((item) => item.entrypoint)
      : [];
  const uiEntrypoints = [
    ...(workspaces ?? []).map((workspace) => workspace.entrypoint),
    ...topbarSurfaces.map((item) => item.entrypoint),
  ];
  for (const declaredEntrypoint of uiEntrypoints) {
    const entrypoint = String(declaredEntrypoint ?? "");
    if (
      !entrypoint.startsWith("payload/ui/") ||
      !entrypoint.endsWith(".html") ||
      entrypoint.includes("..")
    ) {
      fail("PLUGIN_WORKSPACE_ENTRYPOINT_INVALID", entrypoint, "Invalid HTML entrypoint");
      continue;
    }
    const path = resolve(root, entrypoint);
    if (!path.startsWith(`${root}${sep}`)) {
      fail("PLUGIN_PATH_OUT_OF_SCOPE", entrypoint, "Entrypoint escapes package root");
      continue;
    }
    try {
      const html = await readFile(path, "utf8");
      if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
        fail("PLUGIN_INLINE_SCRIPT_FORBIDDEN", entrypoint, "Inline script is blocked by CSP");
      }
      if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(html)) {
        fail("PLUGIN_REMOTE_RESOURCE_FORBIDDEN", entrypoint, "Remote resources are forbidden");
      }
    } catch (error) {
      fail("PLUGIN_ASSET_MISSING", entrypoint, String(error));
    }
  }

  if (manifest.schema_version === 3) {
    const workers = manifest.workers ?? [];
    const workerIds = new Set(workers.map((worker) => worker.id));
    if (
      !manifest.contributions ||
      !Array.isArray(workers) ||
      !Array.isArray(manifest.requested_permissions) ||
      !Array.isArray(manifest.required_services)
    ) {
      fail(
        "PLUGIN_V3_FIELDS_MISSING",
        "plugin.json",
        "v3 requires contributions, workers, requested_permissions and required_services",
      );
    }
    const contributions = manifest.contributions ?? {};
    validateSurfaceReferences(contributions, fail);
    validateChatChipReferences(contributions, manifest.files ?? {}, fail);
    validateStarterViews(contributions, manifest.files ?? {}, manifest.i18n, fail);
    if (contributionCount(contributions) === 0) {
      fail(
        "PLUGIN_CONTRIBUTIONS_MISSING",
        "contributions",
        "v3 requires at least one contribution",
      );
    }
    for (const worker of workers) {
      if (
        !/^[a-z][a-z0-9_-]{1,47}$/.test(worker.id ?? "") ||
        !safePackagePath(worker.entrypoint) ||
        !String(worker.entrypoint).startsWith("payload/worker/") ||
        worker.protocol_version !== "2.0" ||
        worker.isolation !== "sandboxed_plugin"
      ) {
        fail("PLUGIN_WORKER_INVALID", worker.id ?? "workers", "Invalid sandbox Worker declaration");
      }
    }
    validateHostOnlyMethods(manifest, fail);
    const permissions = new Set(
      (manifest.requested_permissions ?? []).map(
        (request) => `${request.worker}:${request.permission}`,
      ),
    );
    for (const request of manifest.requested_permissions ?? []) {
      // 与 Rust validate_v3 一致：`worker == "host" && can_target_host(permission)`。
      const hostPermission = request.worker === "host" && canTargetHost(request.permission);
      if (!hostPermission && !workerIds.has(request.worker)) {
        fail(
          "PLUGIN_PERMISSION_WORKER_UNKNOWN",
          request.worker,
          "Permission references unknown Worker",
        );
      }
      if (
        request.permission === "net.local" &&
        !NET_LOCAL_PAIRED_PERMISSIONS.some((paired) =>
          permissions.has(`${request.worker}:${paired}`),
        )
      ) {
        fail(
          "PLUGIN_PERMISSION_INVALID",
          request.worker,
          "net.local must be requested together with net.fetch or events.connect for the same worker",
        );
      }
    }
    validateWebWindows(contributions.windows ?? [], permissions, fail);
    for (const service of manifest.required_services ?? []) {
      if (!workerIds.has(service.worker) || !permissions.has(`${service.worker}:service.invoke`)) {
        fail(
          "PLUGIN_SERVICE_REQUIREMENT_INVALID",
          service.service_id,
          "Service requires a known Worker with service.invoke permission",
        );
      }
    }
    if ((manifest.contributions?.skills ?? []).length > MAX_PLUGIN_SKILLS) {
      fail(
        "PLUGIN_CONTRIBUTIONS_INVALID",
        "contributions.skills",
        `A plugin may contribute at most ${MAX_PLUGIN_SKILLS} skill`,
      );
    }
    for (const skill of manifest.contributions?.skills ?? []) {
      if (!safePackagePath(skill.entrypoint)) {
        fail("PLUGIN_AGENT_SKILL_INVALID", skill.entrypoint, "Invalid skill entrypoint");
        continue;
      }
      try {
        const source = await readFile(resolve(root, skill.entrypoint), "utf8");
        if (workers.length > 0 && !/^\s*-\s+plugin_worker\s*$/m.test(source)) {
          fail(
            "PLUGIN_AGENT_WORKER_TOOL_MISSING",
            skill.entrypoint,
            "Worker-enabled skills must allow plugin_worker",
          );
        }
      } catch (error) {
        fail("PLUGIN_AGENT_SKILL_MISSING", skill.entrypoint, String(error));
      }
    }
  }

  let actualFiles = [];
  try {
    actualFiles = await payloadFiles(resolve(root, "payload"));
  } catch (error) {
    fail("PLUGIN_PAYLOAD_MISSING", "payload", String(error));
  }
  const declaredFiles = Object.keys(manifest.files ?? {});
  for (const file of actualFiles) {
    if (!Object.hasOwn(manifest.files ?? {}, file)) {
      fail("PLUGIN_CLOSED_FILE_SET_VIOLATION", file, "Payload file is not declared in manifest");
    }
  }
  for (const file of declaredFiles) {
    if (!actualFiles.includes(file)) {
      fail("PLUGIN_CLOSED_FILE_SET_VIOLATION", file, "Declared file is absent from payload");
    }
  }
  warnings.push(
    ...(await lintPluginUiColors(actualFiles, (file) => readFile(resolve(root, file), "utf8"))),
  );
  for (const [file, expected] of Object.entries(manifest.files ?? {})) {
    if (!safePackagePath(file)) {
      fail("PLUGIN_PATH_OUT_OF_SCOPE", file, "Asset must be a safe payload path");
      continue;
    }
    const path = resolve(root, file);
    if (!path.startsWith(`${root}${sep}`) || file.includes("..")) {
      fail("PLUGIN_PATH_OUT_OF_SCOPE", file, "Asset escapes package root");
      continue;
    }
    try {
      const metadata = await stat(path);
      if (!metadata.isFile() || metadata.size > 8 * 1024 * 1024) {
        fail("PLUGIN_ASSET_SIZE_INVALID", file, "Asset is not a regular file or is too large");
        continue;
      }
      const actual = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
      if (actual !== expected) fail("PLUGIN_ASSET_HASH_MISMATCH", file, "SHA-256 mismatch");
    } catch (error) {
      fail("PLUGIN_ASSET_MISSING", file, String(error));
    }
  }

  if (manifest.schema_version === 3) {
    validateDisplayMetadata(manifest, fail);
    await validateIconBytes(manifest, fail);
    await validateCatalogFiles(manifest, fail);
  }
}

/** `ui`：与 Rust `PluginUiManifest`（deny_unknown_fields）和 manifest schema 一致。 */
function validateUiSettings(manifest, fail) {
  if (manifest.ui === undefined) return;
  const ui = manifest.ui;
  if (ui === null || typeof ui !== "object" || Array.isArray(ui)) {
    fail("PLUGIN_MANIFEST_INVALID", "ui", "ui must be an object");
    return;
  }
  for (const key of Object.keys(ui)) {
    if (!PLUGIN_UI_KEYS.includes(key)) {
      fail("PLUGIN_MANIFEST_INVALID", `ui.${key}`, `Unknown ui field: ${key}`);
    }
  }
  if (ui.theme !== undefined && !PLUGIN_UI_THEMES.includes(ui.theme)) {
    fail(
      "PLUGIN_MANIFEST_INVALID",
      "ui.theme",
      `ui.theme must be one of ${PLUGIN_UI_THEMES.join(", ")}`,
    );
  }
}

/** 与 Host `plugin::icon_validate` 同一组阈值：PNG 魔数 + 恰好 200×200（PLUGIN_ICON_PIXEL_SIZE）+ ≤500 KiB。
 * 开发期与打包只接受 200px；Host 安装时仍兼容旧规格 256px。 */
async function validateIconBytes(manifest, fail) {
  const resourceId = manifest.icon?.resource_id;
  if (!resourceId) return;
  const resource = (manifest.contributions?.resources ?? []).find((item) => item.id === resourceId);
  if (!resource || !Object.hasOwn(manifest.files ?? {}, resource.path)) return;
  let bytes;
  try {
    bytes = await readFile(resolve(root, resource.path));
  } catch (error) {
    fail("PLUGIN_ICON_INVALID", resource.path, String(error));
    return;
  }
  if (bytes.length > PLUGIN_ICON_MAX_BYTES) {
    fail("PLUGIN_ICON_INVALID", resource.path, `icon exceeds ${PLUGIN_ICON_MAX_BYTES} bytes`);
  }
  if (!bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    fail("PLUGIN_ICON_INVALID", resource.path, "icon is not a PNG file");
    return;
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== PLUGIN_ICON_PIXEL_SIZE || height !== PLUGIN_ICON_PIXEL_SIZE) {
    fail(
      "PLUGIN_ICON_INVALID",
      resource.path,
      `icon must be ${PLUGIN_ICON_PIXEL_SIZE}×${PLUGIN_ICON_PIXEL_SIZE}, got ${width}×${height}`,
    );
  }
}

/** 词条包必须可解析，且 `locale` 与所属语言条目一致（不许张冠李戴）。 */
async function validateCatalogFiles(manifest, fail) {
  for (const entry of manifest.i18n?.languages ?? []) {
    if (!entry.ui_catalog || !Object.hasOwn(manifest.files ?? {}, entry.ui_catalog)) continue;
    try {
      const catalog = JSON.parse(await readFile(resolve(root, entry.ui_catalog), "utf8"));
      if (catalog.locale !== entry.locale) {
        fail(
          "PLUGIN_I18N_INVALID",
          entry.ui_catalog,
          `catalog locale ${catalog.locale} does not match ${entry.locale}`,
        );
      }
      if (catalog.messages != null && typeof catalog.messages !== "object") {
        fail("PLUGIN_I18N_INVALID", entry.ui_catalog, "messages must be an object");
      }
    } catch (error) {
      fail("PLUGIN_I18N_INVALID", entry.ui_catalog, String(error));
    }
  }
}

function validateDisplayMetadata(manifest, fail) {
  if (manifest.display_name != null) {
    const value = String(manifest.display_name).trim();
    if (!value || value.length > PLUGIN_DISPLAY_NAME_MAX_CHARS) {
      fail("PLUGIN_MANIFEST_INVALID", "display_name", "Invalid display_name");
    }
  }
  if (manifest.description != null) {
    const value = String(manifest.description).trim();
    if (!value || value.length > PLUGIN_DESCRIPTION_MAX_CHARS) {
      fail("PLUGIN_MANIFEST_INVALID", "description", "Invalid description");
    }
  }
  if (manifest.plugin_type != null && !PLUGIN_TYPES.includes(manifest.plugin_type)) {
    fail("PLUGIN_TYPE_INVALID", "plugin_type", `Unknown plugin_type: ${manifest.plugin_type}`);
  }
  if (manifest.icon) {
    const resource = (manifest.contributions?.resources ?? []).find(
      (item) => item.id === manifest.icon.resource_id,
    );
    if (!resource || resource.media_type !== PLUGIN_ICON_MEDIA_TYPE) {
      fail("PLUGIN_ICON_INVALID", "icon", "icon.resource_id must reference image/png resource");
    } else if (!Object.hasOwn(manifest.files ?? {}, resource.path)) {
      fail("PLUGIN_ICON_INVALID", "icon", "icon path missing from files");
    }
  }
  const i18n = manifest.i18n;
  if (!i18n) return;
  if (!LOCALE_TAG_PATTERN.test(i18n.default_locale ?? "")) {
    fail("PLUGIN_I18N_INVALID", "i18n.default_locale", "Invalid default_locale");
  }
  if (!Array.isArray(i18n.languages) || i18n.languages.length === 0) {
    fail("PLUGIN_I18N_INVALID", "i18n.languages", "languages must be a non-empty array");
    return;
  }
  const workspaceIds = (manifest.contributions?.workspaces ?? []).map((item) => item.id);
  const locales = new Set();
  let defaultHit = false;
  for (const entry of i18n.languages) {
    if (!LOCALE_TAG_PATTERN.test(entry.locale ?? "")) {
      fail("PLUGIN_I18N_INVALID", "i18n.languages.locale", `Invalid locale: ${entry.locale}`);
    }
    if (locales.has(entry.locale)) {
      fail("PLUGIN_I18N_INVALID", "i18n.languages.locale", `Duplicate locale: ${entry.locale}`);
    }
    locales.add(entry.locale);
    if (entry.locale === i18n.default_locale) defaultHit = true;
    const label = String(entry.label ?? "").trim();
    if (!label || label.length > PLUGIN_I18N_LABEL_MAX_CHARS) {
      fail("PLUGIN_I18N_INVALID", "i18n.languages.label", "Invalid language label");
    }
    const displayName = String(entry.display_name ?? "").trim();
    if (!displayName || displayName.length > PLUGIN_DISPLAY_NAME_MAX_CHARS) {
      fail("PLUGIN_I18N_INVALID", "i18n.languages.display_name", "Invalid language display_name");
    }
    for (const workspaceId of workspaceIds) {
      const title = entry.workspaces?.[workspaceId]?.title;
      if (
        typeof title !== "string" ||
        !title.trim() ||
        title.length > PLUGIN_DISPLAY_NAME_MAX_CHARS
      ) {
        fail(
          "PLUGIN_I18N_INVALID",
          `i18n.languages.workspaces.${workspaceId}`,
          "Each language must include workspace title",
        );
      }
    }
    if (entry.ui_catalog != null) {
      if (!UI_CATALOG_PATH_PATTERN.test(entry.ui_catalog)) {
        fail("PLUGIN_I18N_INVALID", "i18n.languages.ui_catalog", "Invalid ui_catalog path");
      } else if (!Object.hasOwn(manifest.files ?? {}, entry.ui_catalog)) {
        fail("PLUGIN_I18N_INVALID", "i18n.languages.ui_catalog", "ui_catalog missing from files");
      }
    }
  }
  if (!defaultHit) {
    fail("PLUGIN_I18N_INVALID", "i18n.default_locale", "default_locale must appear in languages");
  }
}

/** 出现位置引用的 workspace 必须已声明；完整规则（尺寸、权限）以 Host 安装校验为准。 */
function validateSurfaceReferences(contributions, fail) {
  const workspaceIds = new Set((contributions.workspaces ?? []).map((item) => item.id));
  for (const key of ["windows", "pages", "editors"]) {
    for (const item of contributions[key] ?? []) {
      if (!workspaceIds.has(item.workspace)) {
        fail("PLUGIN_MANIFEST_INVALID", `contributions.${key}.${item.id}`, "Unknown workspace");
      }
    }
  }
  const transparentFramed = (contributions.windows ?? []).filter(
    (item) => item.transparent && item.chrome !== "none",
  );
  for (const item of transparentFramed) {
    fail(
      "PLUGIN_MANIFEST_INVALID",
      `contributions.windows.${item.id}`,
      'transparent requires chrome "none"',
    );
  }
  validateWindowLaunch(contributions.windows ?? [], (windowId, message) =>
    fail("PLUGIN_MANIFEST_INVALID", `contributions.windows.${windowId}.launch`, message),
  );
}

/** 网页窗口（`content`）规则与 Rust `validate_v3_window_web` 同文；权限只认 `host` worker。 */
function validateWebWindows(windows, permissions, fail) {
  const hasPermission = (permission) => permissions.has(`host:${permission}`);
  for (const window of windows) {
    if (!window.content) continue;
    validateWebWindow(window, hasPermission, (field, message) =>
      fail("PLUGIN_MANIFEST_INVALID", `contributions.windows.${window.id}.${field}`, message),
    );
  }
  validateWebPermissions(windows, hasPermission, (message) =>
    fail("PLUGIN_MANIFEST_INVALID", "requested_permissions", message),
  );
}

const result = {
  valid: errors.length === 0,
  root,
  manifest: manifest ? { plugin_id: manifest.plugin_id, version: manifest.version } : null,
  errors,
  warnings,
};
console.log(JSON.stringify(result, null, 2));
if (!result.valid) process.exitCode = 1;
