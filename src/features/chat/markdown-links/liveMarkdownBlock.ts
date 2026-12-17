import { createContext } from "react";

/**
 * 是否处在流式「在写块」里。在写块的裸网址逐字变长，`http://exa` 这类半截主机名也是合法 origin，
 * 逐帧去抓站点图标会对每个半截 origin 各发一次请求；在写块里只读缓存不抓，定稿或流结束后再抓。
 */
export const LiveMarkdownBlockContext = createContext(false);
