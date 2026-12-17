/**
 * 拖线松手弹出的节点选择层（内测反馈 0100）用到的尺寸、吸附半径、样式与文案键。
 */
import type { DataType } from "../../../../types/workflow";

/**
 * 节点卡片尺寸（`flow/canvas/BaseFlowNode`）：宽取 `w-[260px]`；半高按默认字号档估算——
 * 外框上下边 2 + 标题栏（py-2.5 共 20 + text-body 行高 19）+ 分隔线 1 + 正文（py-3 共 24 +
 * text-caption 行高 18）= 84，取一半。只有一个口时手柄就在半高处。
 */
export const TASK_NODE_CARD_WIDTH = 260;
export const TASK_NODE_CARD_HALF_HEIGHT = 42;

/** 拖连线时吸附端口的半径（屏幕像素）；超出这个范围松手才算落在空白处。 */
export const TASK_CONNECTION_RADIUS = 40;

/** 拖线松手点是否落在节点卡片上（xyflow 给每张卡片外层挂的类名）。 */
export const FLOW_NODE_SELECTOR = ".react-flow__node";

/** 拖线松手弹出的节点选择层。 */
export const NODE_PICKER = {
  /** 「要 文本 / 对象」里多个类型之间的分隔。 */
  typeSeparator: " / ",
  panelWidthClass: "w-64",
  listMaxHeightClass: "max-h-72",
  /** 选择层开着时，源端口到松手点的预览虚线。 */
  previewStrokeWidth: 1.5,
  previewDashArray: "4 4",
} as const;

/** 端口数据类型 → `tasks` namespace 文案键（选择层里提示「要 / 出」哪些类型）。 */
export const TASK_DATA_TYPE_LABEL_KEYS: Record<DataType, string> = {
  text: "graph.nodePicker.type.text",
  number: "graph.nodePicker.type.number",
  boolean: "graph.nodePicker.type.boolean",
  object: "graph.nodePicker.type.object",
  image: "graph.nodePicker.type.image",
  video: "graph.nodePicker.type.video",
  audio: "graph.nodePicker.type.audio",
  file: "graph.nodePicker.type.file",
  list: "graph.nodePicker.type.list",
  any: "graph.nodePicker.type.any",
  trigger: "graph.nodePicker.type.trigger",
};
