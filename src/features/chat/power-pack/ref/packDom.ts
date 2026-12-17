/**
 * 编辑区序列化用的轻量入口：只依赖常量与纯函数，`serializeEditable` 引它不会把 store、
 * 平台命令拖进序列化链路。
 */
import { PACK_REF_DATA_ATTR } from "../constants";
import { parsePackRef, serializePackMarker } from "./packRef";

/** 元素是包 chip 时返回它的 marker（数据坏了返回空串，整块丢弃）；不是包 chip 返回 null。 */
export function packMarkerOf(elem: Element): string | null {
  if (!elem.hasAttribute(PACK_REF_DATA_ATTR)) return null;
  const ref = parsePackRef(elem.getAttribute(PACK_REF_DATA_ATTR) ?? "");
  return ref ? serializePackMarker(ref) : "";
}
