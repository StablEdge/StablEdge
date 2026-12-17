/**
 * 对话包裹（`contributions.chat_chips`）与示例卡「查看」（`starter_cards[].view`）的引用检查，
 * 与 Rust `validate_v3_chat_chips` / `validate_v3_starter` 同口径；图标文件头、资源大小以 Host
 * 安装校验为准。
 */
const CHAT_CHIP_PATH_PATTERN = /^payload\/[A-Za-z0-9._/-]+$/;
const OPEN_TARGETS = { workspace: "workspaces", window: "windows", page: "pages" };
const MANIFEST_INVALID = "PLUGIN_MANIFEST_INVALID";
const I18N_INVALID = "PLUGIN_I18N_INVALID";
const RESOURCE_INVALID = "PLUGIN_CHAT_CHIP_RESOURCE_INVALID";

/** 与 Rust `manifest::limits` 同值。 */
export const MAX_STARTER_VIEW_LABEL_CHARS = 12;
export const MAX_STARTER_VIEW_REF_BYTES = 256;
export const STARTER_VIEW_MIN_WIDTH = 320;
export const STARTER_VIEW_MAX_WIDTH = 640;
export const STARTER_VIEW_MIN_HEIGHT = 240;
export const STARTER_VIEW_MAX_HEIGHT = 720;
const STARTER_VIEW_KEYS = new Set(["workspace", "label", "icon", "ref", "size"]);
const STARTER_VIEW_SIZE_KEYS = ["width", "height"];
const STARTER_IMAGE_EXTENSION = /\.(png|jpe?g|webp)$/i;
const CONTROL_CHARACTER = /\p{Cc}/u;

function safeChipPath(path) {
  if (typeof path !== "string" || !CHAT_CHIP_PATH_PATTERN.test(path)) return false;
  return path.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}

function validateOpen(chip, contributions, fail) {
  const open = chip.open;
  if (open == null) return;
  const field = `contributions.chat_chips.${chip.id}.open`;
  if (open.kind === "none") {
    if (open.id != null) fail(MANIFEST_INVALID, field, 'kind "none" must not carry id');
    return;
  }
  const key = OPEN_TARGETS[open.kind];
  if (!key) {
    fail(MANIFEST_INVALID, field, `Unknown open kind: ${open.kind}`);
    return;
  }
  const declared = (contributions[key] ?? []).some((item) => item.id === open.id);
  if (!declared) fail(MANIFEST_INVALID, field, `open target ${open.kind}:${open.id} not declared`);
}

/**
 * @param {Record<string, unknown>} contributions
 * @param {Record<string, string>} files
 * @param {(code: string, field: string, message: string) => void} fail
 */
export function validateChatChipReferences(contributions, files, fail) {
  const chips = contributions.chat_chips ?? [];
  const chipIds = new Set(chips.map((chip) => chip.id));
  for (const chip of chips) {
    validateOpen(chip, contributions, fail);
    const paths = [chip.icon, ...(chip.content?.files ?? [])].filter((path) => path != null);
    for (const path of paths) {
      if (!safeChipPath(path) || !Object.hasOwn(files, path)) {
        fail(
          RESOURCE_INVALID,
          `contributions.chat_chips.${chip.id}`,
          `${path}: must be a payload/ path listed in files`,
        );
      }
    }
  }
  for (const card of contributions.starter_cards ?? []) {
    const field = `contributions.starter_cards.${card.id}`;
    if (card.action === "insert" && !chipIds.has(card.chip)) {
      fail(MANIFEST_INVALID, field, `insert card must reference a declared chip: ${card.chip}`);
    } else if (card.action !== "insert" && card.chip != null) {
      fail(MANIFEST_INVALID, field, 'chip is only allowed with action "insert"');
    }
  }
}

/** 与 Rust `valid_view_label` 一致：去掉首尾空白后不为空，按字符计数，不含控制字符。 */
function validViewLabel(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    [...value].length <= MAX_STARTER_VIEW_LABEL_CHARS &&
    !CONTROL_CHARACTER.test(value)
  );
}

function validViewRef(value) {
  return (
    typeof value === "string" &&
    new TextEncoder().encode(value).length <= MAX_STARTER_VIEW_REF_BYTES &&
    !CONTROL_CHARACTER.test(value)
  );
}

function validViewSize(size) {
  if (size == null || typeof size !== "object" || Array.isArray(size)) return false;
  const keys = Object.keys(size);
  if (keys.length !== 2 || !keys.every((key) => STARTER_VIEW_SIZE_KEYS.includes(key))) return false;
  const within = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  return (
    within(size.width, STARTER_VIEW_MIN_WIDTH, STARTER_VIEW_MAX_WIDTH) &&
    within(size.height, STARTER_VIEW_MIN_HEIGHT, STARTER_VIEW_MAX_HEIGHT)
  );
}

/** 与 Rust `valid_starter_view` 一致；可选字段缺省（或 `null`）时不查。 */
function validStarterView(view, contributions, files) {
  if (view == null || typeof view !== "object" || Array.isArray(view)) return false;
  if (!Object.keys(view).every((key) => STARTER_VIEW_KEYS.has(key))) return false;
  const declared = (contributions.workspaces ?? []).some((item) => item.id === view.workspace);
  const icon = view.icon;
  return (
    typeof view.workspace === "string" &&
    declared &&
    (view.label == null || validViewLabel(view.label)) &&
    (view.ref == null || validViewRef(view.ref)) &&
    (view.size == null || validViewSize(view.size)) &&
    (icon == null ||
      (safeChipPath(icon) && STARTER_IMAGE_EXTENSION.test(icon) && Object.hasOwn(files, icon)))
  );
}

/**
 * 静态示例卡的 `view` 与 i18n `starter_cards.<id>.view_label`：任一项不合规就报错（Rust 端拒装）。
 * 动态卡的 view 由宿主运行时校验，不合规只丢 view，不在这里。
 * @param {Record<string, unknown>} contributions
 * @param {Record<string, string>} files
 * @param {{ languages?: Array<Record<string, unknown>> } | undefined} i18n
 * @param {(code: string, field: string, message: string) => void} fail
 */
export function validateStarterViews(contributions, files, i18n, fail) {
  for (const card of contributions.starter_cards ?? []) {
    if (card.view == null || validStarterView(card.view, contributions, files)) continue;
    fail(
      MANIFEST_INVALID,
      `contributions.starter_cards.${card.id}.view`,
      "view must reference a declared workspace and stay within label / ref / size / icon limits",
    );
  }
  for (const language of i18n?.languages ?? []) {
    for (const [id, entry] of Object.entries(language.starter_cards ?? {})) {
      if (entry?.view_label == null || validViewLabel(entry.view_label)) continue;
      fail(I18N_INVALID, `i18n.${language.locale}.starter_cards.${id}.view_label`, "invalid");
    }
  }
}
