/** 标题栏「文件」菜单的测试锚点。 */
export const FILE_MENU_TESTID = {
  MENU: "file-titlebar-menu",
  NEW_WINDOW: "file-menu-new-window",
  OPEN_FILE: "file-menu-open-file",
  NEW_PROJECT: "file-menu-new-project",
  SETTINGS: "file-menu-settings",
} as const;

/** `shell` 命名空间下菜单用到的 key；新建窗口与设置沿用标题栏原有的 key。 */
export const FILE_MENU_I18N = {
  TITLE: "titlebar.file",
  NEW_WINDOW: "titlebar.newWindow",
  OPEN_FILE: "titlebar.fileMenu.openFile",
  NEW_PROJECT: "titlebar.fileMenu.newProject",
  SETTINGS: "titlebar.settings",
} as const;
