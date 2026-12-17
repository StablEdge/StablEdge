/**
 * 侧栏内容与容器左右边缘之间的留白，由容器一处说了算。
 *
 * 停靠形态的侧栏是透明的，这 8px 是它和窗口边缘之间的呼吸位；悬浮形态本身就是一张有边框
 * 的卡片，同样的留白会显得选中高亮又肥又靠边，所以卡片用 `SIDEBAR_GUTTER_TIGHT_CLASS`
 * 收窄成 4px。中间隔着 `ChatSidebar`、`AccountMenu` 这些两边共用的子组件，用 CSS 变量比
 * 一路透传布尔属性干净：容器改一处，子树跟着变。
 */
export const SIDEBAR_GUTTER_CLASS = "px-[var(--sidebar-gutter,0.5rem)]";

/** 容器上标它，子树里的 `SIDEBAR_GUTTER_CLASS` 一起收窄，选中高亮随之变小。 */
export const SIDEBAR_GUTTER_TIGHT_CLASS = "[--sidebar-gutter:0.25rem]";
