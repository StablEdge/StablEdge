/**
 * 发送前的注释截图处理单一入口：输入框发送与已发送气泡的编辑重发共用。
 *
 * 顺序固定：先按整条消息实际字节截断 chip 里的截图（异步读取截图大小），再序列化正文，
 * 最后把留下的截图并进图片附件，正文标记与附件都不会引用被截掉的截图（无悬空路径）。
 */
import {
  capHtmlAnnotationShotsExact,
  htmlAnnotationsIn,
  withHtmlAnnotationImages,
  type ImageAttachmentLike,
} from "./chatMarkers";

export interface HtmlAnnotationSendPayload {
  /** 截断后序列化并去掉首尾空白的正文。 */
  text: string;
  /** 入参图片在前、保留下来的注释截图在后（去重）；没有截图时就是入参本身。 */
  images: ImageAttachmentLike[];
}

/**
 * 截断注释截图 → 序列化正文 → 合并图片附件。`serialize` 由调用方传入（输入框的
 * `serializeEditable`），本模块不反向依赖聊天组件。
 */
export async function prepareHtmlAnnotationSend(
  el: HTMLElement,
  images: ImageAttachmentLike[],
  serialize: (el: HTMLElement) => string,
): Promise<HtmlAnnotationSendPayload> {
  await capHtmlAnnotationShotsExact(el);
  const text = serialize(el).trim();
  return { text, images: withHtmlAnnotationImages(images, htmlAnnotationsIn(el)) };
}
