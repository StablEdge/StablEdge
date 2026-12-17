/**
 * 幻灯片 XML 的解析入口，以及元素在文档里的先后次序（纯函数，无 React）。
 *
 * PowerPoint 的叠放顺序就是对象在 `p:spTree` 里的先后：排在后面的盖住前面的，组合里的
 * 子对象整体排在组合所在的位置。图形、图片、表格、图表、文本框各由一个解析函数处理，
 * 每个函数自己解析一遍同一份 XML，所以让每个对象记下「自己的元素在整份文档里排第几」：
 * 同一份 XML 不管解析几次这个数都一样，渲染层拿它就能还原文件里的叠放顺序。
 */

export interface PptxTreeOrdered {
  /**
   * 元素在幻灯片 XML 里的文档顺序，越大越靠上层。
   * 手工构造的模型可以不带；只要有一个对象不带，渲染层就退回按类型分层。
   */
  order?: number;
}

export function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, "application/xml");
}

const ordersByDocument = new WeakMap<Document, Map<Element, number>>();

/** `el` 在它所属文档里按文档顺序排第几（从 0 起）；同一文档只遍历一次。 */
export function treeOrderOf(el: Element): number {
  const doc = el.ownerDocument;
  let orders = ordersByDocument.get(doc);
  if (!orders) {
    orders = new Map<Element, number>();
    const all = doc.getElementsByTagName("*");
    for (let i = 0; i < all.length; i += 1) {
      const node = all.item(i);
      if (node) orders.set(node, i);
    }
    ordersByDocument.set(doc, orders);
  }
  return orders.get(el) ?? -1;
}
