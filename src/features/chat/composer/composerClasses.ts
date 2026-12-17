/**
 * 输入框外框的唯一样式来源：主输入、气泡编辑态、排队编辑态用同一套边框 / 圆角 / 聚焦环，
 * 三者并排出现时不会再各自一套底色和圆角。
 */
/**
 * 雾底，不描边：颜色与圆角只读 --chat-composer-* / --radius-chat-composer，主题自定义改 token 即可。
 * 模糊画在伪元素上（主题把底色调成半透明时生效）：直接给外框加 backdrop-filter 会让框内
 * position:fixed 的弹层（提及 / 技能菜单等）改以外框为定位基准；外框也不建层叠上下文，
 * 否则框内弹层的 z-index 会被困在框里。
 */
export const COMPOSER_FRAME_BASE_CLASS =
  "relative rounded-chat-composer before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:backdrop-blur-md";
/**
 * 聚焦 / 拖入时的底色渐变。单独成类：气泡编辑态的底色由进出编辑的变形补间接管，
 * 再叠一层 CSS transition 会在补间结束时从当前色又渐变一次。
 */
export const COMPOSER_FRAME_TRANSITION_CLASS =
  "transition-colors duration-150 reduce-motion:transition-none";
/** 常态：雾底；聚焦时只把底色压深一档，不加边框和光环。 */
export const COMPOSER_FRAME_IDLE_CLASS = "bg-chat-composer focus-within:bg-chat-composer-focus";
/** 文件拖到框上方：主色浅底。 */
export const COMPOSER_FRAME_DRAG_CLASS = "bg-chat-selected";
/** 语音面板期间只留声波，不铺底。 */
export const COMPOSER_FRAME_BORDERLESS_CLASS = "bg-transparent";
/** 上方贴着排队列表时上沿收成直角，与列表接成一体。 */
export const COMPOSER_FRAME_ATTACHED_CLASS = "rounded-t-none";
/** 主输入的内边距（读 --space-composer-padding）；编辑态（气泡 / 排队）更紧凑。 */
export const COMPOSER_FRAME_PADDING_CLASS = "p-composer";
/**
 * 框内左右内容线：和主输入同一个横向内边距（左 = 回形针图标左缘，右 = 发送键右缘）。
 * 贴在上沿的排队列表（头部、列表）也用它，整块的文字和图标落在同两条竖线上。
 */
export const COMPOSER_INSET_X_CLASS = "px-composer";
/**
 * 带悬停底色的行（排队项、排队编辑框）：底色往内边距里各出 1.5 档，内容仍落在内容线上。
 * 行自己的横向内边距必须等于外出量，所以两半写在一起。
 */
export const COMPOSER_BLEED_X_CLASS = "-mx-1.5";
export const COMPOSER_BLEED_ROW_CLASS = "-mx-1.5 px-1.5";
export const COMPOSER_FRAME_COMPACT_PADDING_CLASS = "p-2.5";
/**
 * 输入框里的选择条（思考开关、历史提示词、附件等）：胶囊形，悬停只换底色。
 * 发送 / 停止键保持原样，不读这里。
 */
export const COMPOSER_CHIP_CLASS =
  "flex h-6 shrink-0 items-center justify-center gap-1 rounded-full text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
export const COMPOSER_CHIP_ON_CLASS = "bg-brand text-on-accent";
export const COMPOSER_CHIP_OFF_CLASS = "text-fg-muted hover:bg-chat-inset hover:text-fg";
export const COMPOSER_ICON_BUTTON_CLASS =
  "flex items-center justify-center rounded-full p-1.5 text-fg-muted transition-colors hover:bg-chat-inset hover:text-fg";

/** 输入框底部的操作条：左侧附件 / 模型等，右侧发送。消息中心的回复框也用这一行。 */
export const COMPOSER_ACTION_BAR_CLASS =
  "mt-2 flex min-w-0 select-none flex-nowrap items-center justify-between gap-2";
/**
 * 操作条左组：打头的是回形针（COMPOSER_ICON_BUTTON_CLASS，p-1.5），整组左移 1.5 档抵掉按钮内边距，
 * 让图标本身贴左内容线；移的是整组，overflow-hidden 的裁切框跟着外扩，悬停圆底不会被切。
 */
export const COMPOSER_ACTION_BAR_START_CLASS =
  "-ml-1.5 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden";
/**
 * 发送键外形（h-8 圆形品牌色，禁用半透明）；左右内边距由调用方按状态给
 *（常态 px-2 为正圆，专注档展开成「开始专注」时 px-3）。消息中心回复框复用同一个。
 */
export const COMPOSER_SEND_BUTTON_CLASS =
  "flex h-8 items-center overflow-hidden rounded-full bg-brand-600 text-on-accent transition-all duration-300 ease-out hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50";
export const COMPOSER_SEND_BUTTON_IDLE_PADDING_CLASS = "px-2";

/** 拖入文件时盖在框上的提示层。 */
export const COMPOSER_DROP_OVERLAY_CLASS =
  "pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-[inherit] bg-chat-selected font-medium text-chat-selected-fg";
