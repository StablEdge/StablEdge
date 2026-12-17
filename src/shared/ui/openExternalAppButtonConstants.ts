/** 「用系统应用打开」快捷按钮的尺寸档位（见 OpenExternalAppButton）。 */
export type OpenExternalAppButtonSize = "xs" | "sm" | "md";

/** 按钮里应用图标的边长（px）；与原 Office 按钮的 `h-[18px]` / `h-5` 一致，`xs` 再小一档。 */
export const OPEN_EXTERNAL_APP_ICON_PX: Record<OpenExternalAppButtonSize, number> = {
  xs: 16,
  sm: 18,
  md: 20,
};
