/*
 * 右键菜单与「问它一句」输入框。宿主没有原生菜单接口，只能在页面里自绘一张卡片；
 * 无框透明窗口只允许出现插件自己画的内容，卡片外不能铺遮罩，所以「点卡片外关闭」
 * 靠 window 捕获阶段的 pointerdown 判断。打开前先请宿主把窗口切到 menu 布局，
 * 切不了（不支持、透明没生效）就把卡片盖在桌宠的小窗里。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const t = NS.t;
  const PANEL = Object.freeze({ MAIN: "main", REDESIGN: "redesign", ASK: "ask" });
  const KEY = Object.freeze({
    ASK: "ask",
    QUIET: "quiet",
    REDESIGN: "redesign",
    CLOSE: "close",
    REDESIGN_OK: "redesign-ok",
    REDESIGN_CANCEL: "redesign-cancel",
    ASK_SEND: "ask-send",
    ASK_CANCEL: "ask-cancel",
  });
  const ASK_ROWS = 3;

  function node(tag, className, attrs = {}, text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.setAttribute(C.NO_DRAG_ATTR, "");
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    if (text) element.textContent = text;
    return element;
  }

  function button(className, key, label, onPress, role = "menuitem") {
    const element = node("button", className, { type: "button", role, "data-key": key }, label);
    element.addEventListener("click", onPress);
    return element;
  }

  /**
   * host：canAsk() / isQuiet() / setQuiet(quiet) / redesign() / closePet() / sendAsk(text) /
   * expand()（Promise<boolean>，true 表示窗口已切到大布局）/ collapse() / onToggle(open)。
   */
  function create(card, host) {
    card.hidden = true;
    card.setAttribute(C.NO_DRAG_ATTR, "");
    let open = false;
    let expanded = false;
    let generation = 0;
    let guardUntil = 0;

    function renderMain() {
      const items = [];
      if (host.canAsk()) items.push(button("menu-item", KEY.ASK, t("menu.ask"), () => show(PANEL.ASK)));
      const quiet = host.isQuiet();
      items.push(
        button("menu-item", KEY.QUIET, t(quiet ? "menu.quietOff" : "menu.quietOn"), () => {
          close();
          host.setQuiet(!quiet);
        }),
        button("menu-item", KEY.REDESIGN, t("menu.redesign"), () => show(PANEL.REDESIGN)),
        button("menu-item", KEY.CLOSE, t("menu.close"), () => {
          close();
          host.closePet();
        }),
      );
      return items;
    }

    function renderRedesign() {
      const actions = node("div", "menu-actions");
      actions.append(
        button("btn btn-secondary", KEY.REDESIGN_CANCEL, t("redesign.cancel"), () => show(PANEL.MAIN)),
        button("btn btn-primary", KEY.REDESIGN_OK, t("redesign.ok"), () => {
          close();
          host.redesign();
        }),
      );
      return [node("p", "menu-title", {}, t("redesign.title")), node("p", "menu-body", {}, t("redesign.body")), actions];
    }

    function renderAsk() {
      const input = node("textarea", "menu-input", {
        rows: ASK_ROWS,
        maxlength: C.ASK_MAX_CHARS,
        placeholder: t("ask.placeholder"),
        "aria-label": t("ask.title"),
      });
      const submit = () => {
        const text = input.value.trim();
        if (!text) return;
        close();
        host.sendAsk(text);
      };
      input.addEventListener("keydown", (event) => {
        if (event.key !== C.KEY_ENTER || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        submit();
      });
      const actions = node("div", "menu-actions");
      actions.append(
        button("btn btn-secondary", KEY.ASK_CANCEL, t("ask.cancel"), () => close()),
        button("btn btn-primary", KEY.ASK_SEND, t("ask.send"), submit),
      );
      return [node("p", "menu-title", {}, t("ask.title")), input, actions];
    }

    function show(panel) {
      const parts = panel === PANEL.ASK ? renderAsk() : panel === PANEL.REDESIGN ? renderRedesign() : renderMain();
      card.replaceChildren(...parts);
      card.dataset.panel = panel;
      card.setAttribute("role", panel === PANEL.MAIN ? "menu" : "dialog");
      card.setAttribute("aria-label", t(panel === PANEL.ASK ? "ask.title" : "menu.label"));
      const target = card.querySelector("textarea") || card.querySelector("button");
      if (target) target.focus({ preventScroll: true });
    }

    /** open 立即置真（等布局时也拦住拖动和单击），卡片等布局切好再显示，免得在小窗里闪一下。 */
    async function openMenu(panel = PANEL.MAIN) {
      if (open) {
        show(panel);
        return;
      }
      open = true;
      const current = ++generation;
      host.onToggle(true);
      const grew = await host.expand();
      if (!open || current !== generation) {
        if (grew) host.collapse();
        return;
      }
      expanded = grew;
      card.hidden = false;
      show(panel);
    }

    /** 先藏卡片再缩回窗口，缩回过程中看不到卡片。 */
    function close({ guard = false } = {}) {
      if (!open) return;
      open = false;
      generation += 1;
      card.hidden = true;
      card.replaceChildren();
      if (guard) guardUntil = performance.now() + C.CLOSE_GUARD_MS;
      if (expanded) {
        expanded = false;
        host.collapse();
      }
      host.onToggle(false);
    }

    card.addEventListener("contextmenu", (event) => event.preventDefault());
    document.addEventListener("keydown", (event) => {
      if (!open || event.key !== C.KEY_ESCAPE) return;
      event.preventDefault();
      close();
    });
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (!open || card.contains(event.target)) return;
        event.stopPropagation();
        close({ guard: true });
      },
      true,
    );
    window.addEventListener("blur", () => close());

    return Object.freeze({
      open: openMenu,
      close,
      isOpen: () => open,
      /** 菜单开着，或刚因点卡片外关掉：这时桌宠不响应单击和拖动。 */
      isBlocking: () => open || performance.now() < guardUntil,
      contains: (target) => card.contains(target),
    });
  }

  NS.menu = Object.freeze({ create, PANEL, KEY });
})();
