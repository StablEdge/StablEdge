/*
 * 桌宠的常量。脚本按 pet.html 的顺序加载，都挂在 window.DeskPet 上，这个文件最先加载。
 * 形象数据（形状、颜色、五官、线宽）不在这里，在 role-data.js。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});

  NS.C = Object.freeze({
    /** storage.kv 键名带版本：以后存档结构变了换新键，旧键直接不认。 */
    KV_PROFILE_KEY: "desk_pet_profile_v1",
    KV_THREAD_KEY: "desk_pet_thread_v1",
    PROFILE_VERSION: 1,
    DEFAULT_PRESET: "excited",

    /** 宿主 bridge 晚于本页脚本就绪时广播的事件。 */
    EVENT_BRIDGE_READY: "stabledge:ready",
    PERMISSION_AGENT_LITE: "agent.lite",
    EVENT_AGENT_RUN: "agent.lite.run",
    THREAD_NEW: "new",
    THREAD_ID: "id",
    ERROR_THREAD_NOT_FOUND: "PLUGIN_AGENT_LITE_THREAD_NOT_FOUND",
    ERROR_AGENT_UNAVAILABLE: "PLUGIN_AGENT_LITE_UNAVAILABLE",
    PHASE: Object.freeze({
      QUEUED: "queued",
      STARTED: "started",
      DELTA: "delta",
      TOOL: "tool",
      WAITING: "waiting",
      COMPLETED: "completed",
      FAILED: "failed",
      STOPPED: "stopped",
      REJECTED: "rejected",
    }),
    TOOL_STARTED: "started",
    ASK_MAX_CHARS: 2000,
    /**
     * 气泡最多 4 行 × 13 个汉字（见 pet.css .bubble）；在 Edge 实测 51 字 + 省略号刚好放满，
     * 留几个字给标点避头尾换行和字体差异，取 48。
     */
    REPLY_PREVIEW_CHARS: 48,
    ELLIPSIS: "…",

    /** 与 plugin.json windows[pet].layouts[].id 一致，三个布局都锚定右下角。 */
    LAYOUT: Object.freeze({ PET: "pet", MENU: "menu", SETUP: "setup" }),
    /** pet 布局的宽度：setLayout 返回后视口可能还没变，等它比这个宽再画大界面。 */
    PET_AREA_WIDTH_PX: 180,
    VIEWPORT_WAIT_MS: 400,

    MOOD: Object.freeze({
      THINKING: "thinking",
      FOCUSED: "focused",
      ALMOST: "almost",
      QUEUED: "queued",
      DRINK: "drink",
      PHONE: "phone",
      FISH: "fish",
      LEFT: "left",
    }),
    POSE: Object.freeze({ STAND: "stand", DRINK: "drink", FISH: "fish", TABLET_STAND: "tabletStand" }),
    /** 单击时随机换的闲时表情包；null 表示回到自己的脸。 */
    IDLE_MOODS: Object.freeze([null, "drink", "phone", "fish"]),
    SLEEP_EYES: "sleepy",
    /** 调工具时端着 iPad，屏幕上画一条固定进度。 */
    FOCUSED_TABLET_PROGRESS: 60,

    BLINK_MIN_MS: 2200,
    BLINK_MAX_MS: 5600,
    BLINK_HOLD_MS: 130,
    DOUBLE_BLINK_CHANCE: 0.2,
    DOUBLE_BLINK_GAP_MS: 220,
    IDLE_SLEEP_MS: 30000,
    IDLE_MOOD_HOLD_MS: 10000,
    BOUNCE_MS: 500,
    PHRASE_DELAY_MS: 350,
    PHRASE_SHOW_MS: 2600,
    CLOSE_HIDE_MS: 2400,
    HINT_FLASH_MS: 2600,
    REPLY_SHOW_MS: 15000,
    NOTICE_SHOW_MS: 6000,
    RESULT_MOOD_HOLD_MS: 8000,
    CLOSE_GUARD_MS: 500,
    PHRASE_COUNT: 8,

    /** 眼珠跟随：最多挪多少（脸部坐标），离得越近挪得越少。 */
    PUPIL_TRAVEL: 2.5,
    EYES_TRAVEL: 1.5,
    LOOK_DISTANCE_DIVISOR: 40,
    EYE_LINE_RATIO: 0.45,

    BUTTON_PRIMARY: 0,
    DRAG_THRESHOLD_PX: 4,
    KEY_ESCAPE: "Escape",
    KEY_ENTER: "Enter",
    NO_DRAG_ATTR: "data-se-no-drag",
    REDUCED_MOTION_QUERY: "(prefers-reduced-motion: reduce)",
    DESIGNER_TABS: Object.freeze(["presets", "shape", "color", "eyes", "mouth"]),

    CSS_VAR: Object.freeze({ INK: "--dp-ink", PAPER: "--dp-paper" }),
    CLASS: Object.freeze({
      REDUCED_MOTION: "reduced-motion",
      OPAQUE: "opaque",
      MODE_SETUP: "mode-setup",
      MODE_PET: "mode-pet",
      MENU_OPEN: "menu-open",
      MENU_WIDE: "menu-wide",
      SLEEPING: "sleeping",
      HOVER: "hover",
      BLINK: "blink",
      BOUNCE: "bounce",
      SHOW: "show",
      CLICKABLE: "clickable",
      HAS_BUBBLE: "has-bubble",
      HEAD_PROP: "dp-head-prop",
      SELECTED: "is-selected",
      PUPIL: "dp-pupil",
      EYES: "dp-eyes",
      EYES_LOOK: "dp-eyes-look",
    }),
  });
})();
