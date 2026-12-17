/**
 * 画布图层顺序（设计附录 A.4）。各批不得自写 z-index，一律引用这里。
 */
export const XLSX_CANVAS_Z = {
  /** 内容画布（批 1） */
  CONTENT: 0,
  /** 叠加画布：选区、活动格框、冻结线 + 各批登记的装饰 */
  OVERLAY: 1,
  /** 对象层：图片、图表、形状、占位框；批 4 加手柄和拖动 */
  OBJECTS: 2,
  /** 表头画布 */
  HEADERS: 3,
  /** 编辑浮层（常驻输入框 / 格内编辑框，批 2） */
  EDITOR: 4,
  /** 弹出层（筛选下拉、右键菜单、查找框，批 2 / 批 3；走 shared/ui/overlay，不进网格 DOM） */
  POPUP: 5,
} as const;
