/** 媒体查看器的数据形状（方案 §3–§4）。 */

export type MediaKind = "image" | "video";

/** 生图结果的说明（Q-284）：查看器底部显示模型与提示词全文。 */
export interface MediaCaption {
  prompt: string;
  /** 公开展示的模型名；旧数据或流式未拼全时可能没有。 */
  model?: string;
}

export interface MediaItem {
  kind: MediaKind;
  /** 标题栏显示的文件名。 */
  name: string;
  /** 本机路径；正文内联的 data URL 图片没有。 */
  path?: string;
  /** 已可直接显示的 data / blob URL（没有 path 时必有）。 */
  src?: string;
  /** 去重与定位用的键：有路径用规范化路径，否则用来源 URL。 */
  sourceKey: string;
  /** 只有生图（`creative_image`）结果带；其它图片一律没有。 */
  caption?: MediaCaption;
}

/**
 * 从哪里打开。只有输入框里的图片 chip 传（`chipId` 是 chip 的附件 id）：编辑后可以「确定修改」，
 * 原位换掉那张图；其它来源不传，编辑后只能另存或插入对话。
 */
export type MediaViewerOrigin = { kind: "composer"; chipId: string };

export interface MediaViewerRequest {
  /** 要打开的这一项。 */
  item: MediaItem;
  /** 所在对话；给了才会枚举整段对话的图片做左右切换。 */
  threadId?: string | null;
  /** 打开来源；输入框 chip 打开时不带 threadId，列表里只有这一张。 */
  origin?: MediaViewerOrigin;
}
