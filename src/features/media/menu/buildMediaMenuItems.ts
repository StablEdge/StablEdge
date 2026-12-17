/**
 * 媒体右键菜单的项（方案 §5，纯函数）：按类型、有无路径、是否在查看器里生成。
 * 没有路径时「复制路径」「添加到输入框」「在文件夹中显示 / 打开方式」直接隐藏，不置灰；
 * 图片例外：网络图片仍可「复制图片链接」，知道所在对话的内联图仍可「添加到输入框」。
 */
import { IMAGE_CONVERT_FORMAT, type ImageConvertFormat } from "../convert/imageConvertConstants";
import type { MediaKind } from "../viewer/mediaViewerTypes";

export const MEDIA_MENU_ID = {
  VIEW: "media.view",
  EDIT: "media.edit",
  SAVE_AS: "media.saveAs",
  CONVERT_PNG: "media.convertPng",
  CONVERT_JPG: "media.convertJpg",
  COPY_IMAGE: "media.copyImage",
  COPY_PATH: "media.copyPath",
  ADD_TO_COMPOSER: "media.addToComposer",
} as const;

export type MediaMenuId = (typeof MEDIA_MENU_ID)[keyof typeof MEDIA_MENU_ID];

/** 「转为 …」项对应的目标格式。 */
export const CONVERT_MENU_ID: Record<ImageConvertFormat, MediaMenuId> = {
  [IMAGE_CONVERT_FORMAT.PNG]: MEDIA_MENU_ID.CONVERT_PNG,
  [IMAGE_CONVERT_FORMAT.JPG]: MEDIA_MENU_ID.CONVERT_JPG,
};

export interface MediaMenuContext {
  kind: MediaKind;
  hasPath: boolean;
  /** 在查看器里右键：不显示「查看」。 */
  inViewer: boolean;
  /** 图片编辑入口是否开放（二期前为 false）。 */
  editEnabled: boolean;
  /** 图片能转成的格式（已是该格式的不列）；不给就不列「转为 …」。 */
  convertFormats?: readonly ImageConvertFormat[];
  /** 没有本机路径的网络图片：「复制图片链接」复制它的 URL。 */
  hasRemoteUrl?: boolean;
  /** 没有本机路径的内联图片能否引入对话（要知道所在对话）。 */
  canAttachInline?: boolean;
}

export interface MediaMenuLayout {
  /** 媒体自己的菜单组（每组之间画分隔线）。 */
  groups: MediaMenuId[][];
  /** 是否追加「在文件夹中显示 / 打开方式」组（需要本机路径）。 */
  withOpenEntries: boolean;
}

export function buildMediaMenuItems({
  kind,
  hasPath,
  inViewer,
  editEnabled,
  convertFormats = [],
  hasRemoteUrl = false,
  canAttachInline = false,
}: MediaMenuContext): MediaMenuLayout {
  const isImage = kind === "image";
  const head: MediaMenuId[] = [];
  if (!inViewer) head.push(MEDIA_MENU_ID.VIEW);
  if (isImage && editEnabled) head.push(MEDIA_MENU_ID.EDIT);

  const actions: MediaMenuId[] = [MEDIA_MENU_ID.SAVE_AS];
  if (isImage) {
    actions.push(...convertFormats.map((format) => CONVERT_MENU_ID[format]));
    actions.push(MEDIA_MENU_ID.COPY_IMAGE);
  }
  if (hasPath || (isImage && hasRemoteUrl)) actions.push(MEDIA_MENU_ID.COPY_PATH);
  if (hasPath || (isImage && canAttachInline)) actions.push(MEDIA_MENU_ID.ADD_TO_COMPOSER);

  return {
    groups: [head, actions].filter((group) => group.length > 0),
    withOpenEntries: hasPath,
  };
}
