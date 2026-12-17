/** Shared plugin display constants — keep in sync with src-tauri/src/plugin/constants.rs */

// 图标边长只有一个来源：打包门禁 plugin-icon-gate.mjs（与 Host PLUGIN_ICON_PIXEL_SIZE 一致）。
export { PLUGIN_ICON_PIXEL_SIZE } from "./plugin-icon-gate.mjs";
export const PLUGIN_ICON_MAX_BYTES = 500 * 1024;
export const PLUGIN_ICON_MEDIA_TYPE = "image/png";
export const PLUGIN_ICON_PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const PLUGIN_DISPLAY_NAME_MAX_CHARS = 80;
export const PLUGIN_DESCRIPTION_MAX_CHARS = 200;
export const PLUGIN_I18N_LABEL_MAX_CHARS = 40;
export const PLUGIN_I18N_PATH_PREFIX = "payload/i18n/";

export const PLUGIN_TYPE_WORKSPACE = "workspace";
export const PLUGIN_TYPE_KNOWLEDGE = "knowledge";
export const PLUGIN_TYPE_SKILL = "skill";
export const PLUGIN_TYPE_INTEGRATION = "integration";
export const PLUGIN_TYPE_UTILITY = "utility";

export const PLUGIN_TYPES = [
  PLUGIN_TYPE_WORKSPACE,
  PLUGIN_TYPE_KNOWLEDGE,
  PLUGIN_TYPE_SKILL,
  PLUGIN_TYPE_INTEGRATION,
  PLUGIN_TYPE_UTILITY,
];

/** manifest `ui.theme` 取值；与 Rust `PluginUiTheme` 的 serde 名一致。 */
export const PLUGIN_UI_THEMES = ["host", "none"];
export const PLUGIN_UI_KEYS = ["theme"];

export const LOCALE_TAG_PATTERN = /^[a-z]{2}(-[A-Z]{2})?$/;
export const UI_CATALOG_PATH_PATTERN = /^payload\/i18n\/[A-Za-z0-9._/-]+\.json$/;
