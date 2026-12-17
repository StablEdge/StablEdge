/**
 * HTML 预览注释（0.4.5 §2.28）的前端常量。契约字段与上限在
 * `src/generated/htmlAnnotationProtocol.ts`（由 `protocol/html-annotation-v1` 生成），这里只放
 * 前端自己的标记格式、界面尺寸与交互参数。
 */
import {
  HTML_ANNOTATION_MAX_TARGETS,
  HTML_ANNOTATION_SHOT_MAX_BYTES,
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES,
} from "../../../generated/htmlAnnotationProtocol";

/**
 * 预览 iframe 的 sandbox：**只**放开同源，让外层能读 `contentDocument` 做元素命中；
 * 绝不放开脚本、表单、弹窗与顶层导航——页面脚本跑不起来，就没有从页面反向操作外层的通道。
 * 单测锁定这个取值，见 `HtmlPreview.test.tsx`。
 */
export const HTML_PREVIEW_SANDBOX = "allow-same-origin";
/** sandbox 里永远不允许出现的令牌（单测逐个断言）。 */
export const HTML_PREVIEW_FORBIDDEN_SANDBOX_TOKENS = [
  "allow-scripts",
  "allow-top-navigation",
  "allow-top-navigation-by-user-activation",
  "allow-forms",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-modals",
] as const;

/** 消息里的注释标记：`<html-annotation:{json}>`，sidecar 展开成 `<annotation>` XML。 */
export const HTML_ANNOTATION_MARKER_PREFIX = "<html-annotation:";
export const HTML_ANNOTATION_MARKER_SUFFIX = ">";
/** 切分消息正文用的正则源；JSON 里的尖括号已转义，所以 `[^>]+` 能界定边界。 */
export const HTML_ANNOTATION_MARKER_SOURCE = "<html-annotation:[^>]+>";
/** 输入框 chip 上承载注释 JSON 的属性。已发送气泡里的 pill 不带它，便于按输入框数条数。 */
export const HTML_ANNOTATION_REF_ATTR = "data-html-annotation-ref";

/**
 * 截图额度按整条消息里截图的**实际字节**累加（见 `shotBudget.ts`），不再按张数折算。
 * 下面两个只用于提示文案里的上限数字。
 */
const BYTES_PER_KIB = 1024;
export const HTML_ANNOTATION_SHOT_MAX_KIB = HTML_ANNOTATION_SHOT_MAX_BYTES / BYTES_PER_KIB;
export const HTML_ANNOTATION_SHOT_TOTAL_MAX_MIB =
  HTML_ANNOTATION_SHOT_TOTAL_MAX_BYTES / BYTES_PER_KIB / BYTES_PER_KIB;
/** 截图 JPEG 质量：先用第一档，超过单张上限再用第二档重试一次。 */
export const HTML_ANNOTATION_SHOT_QUALITIES = [82, 55] as const;
/**
 * 宿主裁切时在区域四周外扩的 CSS 像素，与 `src-tauri/src/html_annotation/crop.rs` 的
 * `CROP_PADDING_CSS_PX` 一致。前端先把区域往 iframe 内收这么多，外扩后正好不出 iframe。
 */
export const HOST_CROP_PADDING_CSS_PX = 8;
/** 区域被收没了（元素贴在 iframe 边上）时保留的最小边长。 */
export const MIN_SHOT_EDGE_CSS_PX = 1;
/** 隐藏覆盖层后等几帧再截图，确保高亮框、气泡、标号已从画面上消失。 */
export const HTML_ANNOTATION_CAPTURE_SETTLE_FRAMES = 2;

/** 输入法组字期间按键的 keyCode（部分 WebView 上 `isComposing` 不可靠，用它兜底）。 */
export const IME_PROCESS_KEY_CODE = 229;
export const ESCAPE_KEY = "Escape";
/** 按住时覆盖层临时放行指针（`KeyboardEvent.key`）。 */
export const SPACE_KEY = " ";
/** 选中元素切到父 / 子元素。 */
export const ARROW_UP_KEY = "ArrowUp";
export const ARROW_DOWN_KEY = "ArrowDown";

/** 悬停标签里最多列几个 class。 */
export const LABEL_MAX_CLASSES = 2;
/** 去掉 outerHTML 里内联的 base64 资源，避免摘录被一张图片占满。 */
export const DATA_URI_RE = /data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g;
export const DATA_URI_PLACEHOLDER = "data:…";
export const TRUNCATION_SUFFIX = "…";

/** 评论框宽度（rem 换算的 px，用于贴边夹取）与离元素的间距。 */
export const COMMENT_BOX_WIDTH_PX = 288;
export const COMMENT_BOX_HEIGHT_PX = 148;
export const COMMENT_BOX_GAP_PX = 8;
/** 编号标记圆点直径。 */
export const PIN_SIZE_PX = 20;
/** 悬停高亮框的边框宽度；高亮框的 borderWidth 与尺寸标签的偏移都由它派生。 */
export const HIGHLIGHT_BORDER_PX = 2;
/** 尺寸标签底边与高亮框上沿内侧（边框内缘）之间的间距。 */
export const HIGHLIGHT_LABEL_GAP_PX = 4;
/** 截图期间「截图中」小标签的尺寸与离覆盖层边缘的距离（四角避让用）。 */
export const SHOT_STATUS_WIDTH_PX = 112;
export const SHOT_STATUS_HEIGHT_PX = 28;
export const SHOT_STATUS_MARGIN_PX = 12;
/** 「已添加」等提示停留时长。 */
export const FEEDBACK_MS = 1800;

/** 拖拽框选：指针移动超过这个距离（CSS 像素）才算开始拖框，否则仍按点击处理。 */
export const AREA_DRAG_THRESHOLD_PX = 4;
/** 框选结果的最小边长（CSS 像素）：拖出的框比这小就当作一次点击。 */
export const AREA_MIN_SIZE_PX = 8;
/** `PointerEvent.button` 的主键（左键）。 */
export const PRIMARY_POINTER_BUTTON = 0;

/** 框选提示：候选元素面积超过「框面积 × 该倍数」就不给提示（提示太泛，不如不给）。 */
export const AREA_HINT_MAX_AREA_RATIO = 4;
/** 框选提示最多扫描多少个元素；超过就只走「框中心命中」兜底，避免大页面卡顿。 */
export const AREA_HINT_MAX_SCAN_ELEMENTS = 3000;
/** 判定「完全落在框内」时容忍的亚像素误差（CSS 像素）。 */
export const AREA_HINT_CONTAIN_EPSILON_PX = 0.5;
/**
 * 界面上一次最多选中几个元素（Shift / Ctrl / ⌘ 多选），直接取协议上限。
 * 第一个元素写顶层字段、其余写 `targets`，所以 `targets` 最多上限 − 1 项，不会超过 schema。
 */
export const HTML_ANNOTATION_MAX_TARGETS_UI = HTML_ANNOTATION_MAX_TARGETS;
/** 源码行号反查（`sourceLocate.ts`）：源文本超过这个长度（UTF-16 码元）直接放弃，不解析。 */
export const SOURCE_LOCATE_MAX_CHARS = 2 * 1024 * 1024;
/** 行号反查降级搜索用的文本片段长度（取元素 textContent 折叠空白后的开头）。 */
export const SOURCE_LOCATE_HINT_TEXT_CHARS = 40;
/** 评论框标题里摘录的选中文字长度（从选区浮条进来时）。 */
export const SELECTION_LABEL_TEXT_CHARS = 40;
/**
 * 预览管线往 srcdoc 里**新增**的节点（base、提示 script、style 等）必须带这个属性：
 * `elementPath` 计序号时跳过它们，保证序号仍与源文件同构。htmlInline 目前只做
 * link → style 的一对一替换（不新增节点），见 `SOURCE_LOCATE_REPLACED_TAGS`。
 */
export const HTML_INJECTED_NODE_ATTR = "data-se-injected";
/** htmlInline 一对一替换的标签：预览里的标签 → 源文件里的标签与 rel 令牌。 */
export const SOURCE_LOCATE_REPLACED_TAGS: Readonly<Record<string, { tag: string; rel: string }>> = {
  style: { tag: "link", rel: "stylesheet" },
};
