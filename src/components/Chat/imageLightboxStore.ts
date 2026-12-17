/**
 * 旧灯箱入口的薄适配：内部改调媒体查看器（方案 §3），调用方可分步迁移。
 */
import { openMediaViewer } from "../../features/media/viewer/openMediaViewer";
import { pathItem, srcItem } from "../../features/media/viewer/mediaSource";
import type {
  MediaCaption,
  MediaItem,
  MediaViewerOrigin,
} from "../../features/media/viewer/mediaViewerTypes";

export interface ImageLightboxRequest {
  /** 本机图片路径；已有 data/blob URL 时可为空。 */
  path?: string;
  /** 标题。 */
  name: string;
  /** 输入框里尚未落盘的粘贴图片可直接使用 blob URL。 */
  src?: string;
  /** 所在对话；给了才能左右切换整段对话的图片。 */
  threadId?: string | null;
  /** 生图结果的提示词与模型；查看器底部显示。 */
  caption?: MediaCaption;
  /** 打开来源；只有输入框里的图片 chip 传。 */
  origin?: MediaViewerOrigin;
}

function withCaption(item: MediaItem, caption: MediaCaption | undefined): MediaItem {
  return caption ? { ...item, caption } : item;
}

/**
 * React 组件和 contentEditable 的原生 DOM 事件共用这一入口。
 * 本机图片在「打开方式」里设成系统默认时交给系统程序，否则开查看器。
 */
export function openImageLightbox(request: ImageLightboxRequest): void {
  const { path, src, name, threadId, caption, origin } = request;
  if (path) {
    const item = { ...pathItem(path, "image", name), ...(src ? { src } : {}) };
    openMediaViewer({ item: withCaption(item, caption), threadId, origin });
    return;
  }
  if (src) openMediaViewer({ item: withCaption(srcItem(src, name), caption), threadId, origin });
}
