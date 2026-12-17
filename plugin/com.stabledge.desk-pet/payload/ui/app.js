/*
 * 总控：读存档决定进设计界面还是桌宠形态，管窗口布局切换、透明降级、减少动态效果，
 * 把桌宠、菜单、问话三个模块接起来。窗口能力一律以 window.capabilities() 为准，
 * 不假设 manifest 声明的透明 / 布局一定生效；接口缺失或调用失败都静默回落到当前尺寸。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const R = NS.roleData;
  const S = NS.storage;
  const t = NS.t;
  const MODE = Object.freeze({ BOOT: "boot", SETUP: "setup", PET: "pet" });
  const NO_MOTION = Object.freeze({ matches: false });

  function byId(id) {
    return document.getElementById(id);
  }

  function reducedMotionQuery() {
    return typeof window.matchMedia === "function" ? window.matchMedia(C.REDUCED_MOTION_QUERY) : NO_MOTION;
  }

  /** setLayout 返回时 WebView 视口可能还没跟着变，等它变宽（或超时）再画大界面，免得挤在小窗里闪一下。 */
  function waitForViewport() {
    if (window.innerWidth > C.PET_AREA_WIDTH_PX) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (grew) => {
        window.removeEventListener("resize", check);
        window.clearTimeout(timer);
        resolve(grew);
      };
      const check = () => {
        if (window.innerWidth > C.PET_AREA_WIDTH_PX) done(true);
      };
      const timer = window.setTimeout(() => done(window.innerWidth > C.PET_AREA_WIDTH_PX), C.VIEWPORT_WAIT_MS);
      window.addEventListener("resize", check);
    });
  }

  async function initialize() {
    const api = window.stabledgePlugin;
    const root = document.documentElement;
    const els = {
      setup: byId("setup"),
      stage: byId("stage"),
      menu: byId("menu"),
      hint: byId("hint"),
    };
    const motion = reducedMotionQuery();
    const isAnimated = () => !motion.matches;
    root.style.setProperty(C.CSS_VAR.INK, R.FACE_STYLE.ink);
    root.style.setProperty(C.CSS_VAR.PAPER, R.FACE_STYLE.white);
    root.classList.toggle(C.CLASS.REDUCED_MOTION, !isAnimated());

    let context = {};
    try {
      context = (await api.ready()) || {};
    } catch {
      // ready 失败时按「什么权限都没有」继续，至少把形象画出来。
    }
    const win = api.window || null;
    const caps = win && typeof win.capabilities === "function" ? await win.capabilities().catch(() => null) : null;
    const transparent = Boolean(caps && caps.transparent);
    const layouts = caps && Array.isArray(caps.layouts) ? caps.layouts : [];

    let mode = MODE.BOOT;
    let current = null;
    let designer = null;
    let hintTimer = 0;

    function flashHint(text, holdMs = C.HINT_FLASH_MS) {
      window.clearTimeout(hintTimer);
      els.hint.textContent = text;
      els.hint.hidden = false;
      hintTimer = window.setTimeout(() => (els.hint.hidden = true), holdMs);
    }

    function supports(layoutId) {
      return Boolean(win && typeof win.setLayout === "function" && layouts.includes(layoutId));
    }

    /** 返回是否真的切成功；不支持或失败都不打扰用户，界面按当前尺寸摆。 */
    async function setLayout(layoutId) {
      if (!supports(layoutId)) return false;
      try {
        await win.setLayout(layoutId);
        return true;
      } catch {
        return false;
      }
    }

    function setMode(next) {
      mode = next;
      document.body.classList.toggle(C.CLASS.MODE_SETUP, next === MODE.SETUP);
      document.body.classList.toggle(C.CLASS.MODE_PET, next === MODE.PET);
    }

    function closePet() {
      const closing = win && typeof win.close === "function" ? win.close() : api.ui && api.ui.close();
      if (closing && typeof closing.catch === "function") closing.catch(() => {});
    }

    function persist(profile) {
      return S.saveProfile(api, profile).then(
        () => true,
        () => {
          flashHint(t("hint.saveFailed"));
          return false;
        },
      );
    }

    const menuHost = {
      canAsk: () => ask.available(),
      isQuiet: () => pet.isQuiet(),
      setQuiet(quiet) {
        pet.setQuiet(quiet);
        if (!current) return;
        current = { ...current, quiet };
        void persist(current);
      },
      redesign: () => void enterSetup(current),
      closePet,
      sendAsk: (text) => void ask.send(text),
      async expand() {
        if (!transparent || !supports(C.LAYOUT.MENU)) return false;
        if (!(await setLayout(C.LAYOUT.MENU))) return false;
        const grew = await waitForViewport();
        document.body.classList.toggle(C.CLASS.MENU_WIDE, grew);
        return true;
      },
      collapse() {
        document.body.classList.remove(C.CLASS.MENU_WIDE);
        void setLayout(C.LAYOUT.PET);
      },
      onToggle(open) {
        document.body.classList.toggle(C.CLASS.MENU_OPEN, open);
        pet.onMenuToggle(open);
      },
    };
    const menu = NS.menu.create(els.menu, menuHost);

    const pet = NS.pet.create(
      { pet: byId("pet"), action: byId("action"), figure: byId("figure"), bubble: byId("bubble"), close: byId("close") },
      {
        win,
        isAnimated,
        isActive: () => mode === MODE.PET,
        menu,
        openMenu: () => menu.open(),
        closePet,
        flashHint,
      },
    );
    const ask = NS.ask.create({ api, granted: context.granted_permissions, pet });

    async function enterSetup(previous) {
      menu.close();
      setMode(MODE.SETUP);
      els.stage.hidden = true;
      if (await setLayout(C.LAYOUT.SETUP)) await waitForViewport();
      if (mode !== MODE.SETUP) return;
      els.setup.hidden = false;
      designer = NS.designer.create(els.setup, {
        initial: previous ? previous.appearance : S.defaultAppearance(),
        canCancel: Boolean(previous),
        isAnimated,
        onConfirm: (appearance) => {
          const profile = S.makeProfile(appearance, previous ? previous.quiet : false);
          enterPet(profile);
          void persist(profile);
        },
        onCancel: () => enterPet(previous),
      });
    }

    function enterPet(profile) {
      if (!profile) return;
      current = profile;
      if (designer) designer.destroy();
      designer = null;
      els.setup.hidden = true;
      setMode(MODE.PET);
      els.stage.hidden = false;
      pet.setAppearance(profile.appearance, profile.quiet);
      void setLayout(C.LAYOUT.PET);
    }

    const onMotionChange = () => {
      root.classList.toggle(C.CLASS.REDUCED_MOTION, !isAnimated());
      pet.redraw();
      if (designer) designer.refresh();
    };
    if (typeof motion.addEventListener === "function") motion.addEventListener("change", onMotionChange);

    // 透明没生效（或根本不在独立窗口里）就铺主题底色加圆角，绝不露出黑底。
    if (!transparent) {
      root.classList.add(C.CLASS.OPAQUE);
      flashHint(t(win ? "hint.opaque" : "hint.noWindowApi"));
    }

    const saved = await S.loadProfile(api);
    if (saved) enterPet(saved);
    else await enterSetup(null);
  }

  NS.app = Object.freeze({ initialize, waitForViewport });

  if (window.stabledgePlugin) void initialize();
  else window.addEventListener(C.EVENT_BRIDGE_READY, () => void initialize(), { once: true });
})();
