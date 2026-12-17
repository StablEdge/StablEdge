/*
 * 「设计我的形象」界面，照 src/features/agent-team/AppearanceDesigner.tsx：左侧大预览 + 随机，
 * 右侧 预设 / 形状 / 颜色 / 眼睛 / 嘴巴 五个页签的选项网格，底部一排表情包预览。
 * 「就它了」先弹二次确认，确认后才交给调用方存档；能取消时（重新设计）多一个「取消」。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const R = NS.roleData;
  const t = NS.t;
  const S = NS.storage;
  const { renderPet } = NS.render;
  const SWATCH_VIEW_BOX = "0 0 20 20";
  const SWATCH = { cx: 10, cy: 10, r: 9 };
  const ACTION = Object.freeze({
    SHUFFLE: "shuffle",
    CONFIRM: "confirm",
    CANCEL: "cancel",
    CONFIRM_OK: "confirm-ok",
    CONFIRM_BACK: "confirm-back",
  });

  function node(tag, className, attrs = {}, text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    if (text) element.textContent = text;
    return element;
  }

  function actionButton(className, action, label, onPress) {
    const button = node("button", className, { type: "button", "data-action": action }, label);
    button.addEventListener("click", onPress);
    return button;
  }

  function swatch(value) {
    const svg = NS.render.el("svg", { viewBox: SWATCH_VIEW_BOX, "aria-hidden": "true", class: "setup-swatch" });
    NS.render.el("circle", { ...SWATCH, fill: value }, svg);
    return svg;
  }

  function optionsFor(tab, value) {
    const part = (index) => t("designer.option", { part: t(`designer.tab.${tab}`), index: index + 1 });
    switch (tab) {
      case "shape":
        return R.SHAPE_IDS.map((shape, index) => ({
          key: shape,
          label: part(index),
          selected: value.shape === shape,
          preview: { ...value, shape },
          apply: () => ({ ...value, shape }),
        }));
      case "color":
        return R.COLORS.map((color, index) => ({
          key: color.id,
          label: part(index),
          selected: value.color === color.id,
          swatch: color.value,
          apply: () => ({ ...value, color: color.id }),
        }));
      case "eyes":
        return R.EYE_IDS.map((eyes, index) => ({
          key: eyes,
          label: part(index),
          selected: value.eyes === eyes,
          preview: { ...value, eyes },
          apply: () => ({ ...value, eyes }),
        }));
      case "mouth":
        return R.MOUTH_IDS.map((mouth, index) => ({
          key: mouth,
          label: part(index),
          selected: value.mouth === mouth,
          preview: { ...value, mouth },
          apply: () => ({ ...value, mouth }),
        }));
      default:
        return R.PRESET_IDS.map((id) => ({
          key: id,
          label: t(`preset.${id}`),
          selected: S.sameAppearance(R.PRESETS[id], value),
          preview: R.PRESETS[id],
          apply: () => ({ ...R.PRESETS[id] }),
        }));
    }
  }

  /**
   * options：initial（起始外观）、canCancel、isAnimated()、onConfirm(appearance)、onCancel()。
   */
  function create(root, options) {
    let value = S.normalizeAppearance(options.initial);
    let tab = C.DESIGNER_TABS[0];
    const animated = () => Boolean(options.isAnimated && options.isAnimated());

    const card = node("div", "setup-card", { role: "dialog", "aria-label": t("designer.title") });
    const head = node("header", "setup-head");
    head.append(node("h1", "setup-title", {}, t("designer.title")), node("p", "setup-hint", {}, t("designer.hint")));
    const preview = node("div", "setup-preview");
    const side = node("div", "setup-side");
    side.append(preview, actionButton("btn btn-secondary", ACTION.SHUFFLE, t("designer.shuffle"), () => update(S.randomAppearance())));
    const tabs = node("div", "setup-tabs", { role: "tablist" });
    const grid = node("div", "setup-grid", { role: "tabpanel" });
    const optionsPane = node("div", "setup-options");
    optionsPane.append(tabs, grid);
    const main = node("div", "setup-main");
    main.append(side, optionsPane);
    const moods = node("section", "setup-moods");
    const moodList = node("ul", "setup-mood-list");
    moods.append(node("p", "setup-moods-title", {}, t("designer.moods")), moodList);
    const foot = node("footer", "setup-foot");
    if (options.canCancel) {
      foot.append(actionButton("btn btn-secondary", ACTION.CANCEL, t("designer.cancel"), () => options.onCancel()));
    }
    foot.append(actionButton("btn btn-primary", ACTION.CONFIRM, t("designer.confirm"), openConfirm));
    const confirm = buildConfirm();
    card.append(head, main, moods, foot, confirm);
    root.replaceChildren(card);

    function buildConfirm() {
      const layer = node("div", "setup-confirm", { role: "alertdialog", "aria-label": t("confirm.title") });
      layer.hidden = true;
      const box = node("div", "setup-confirm-box");
      const buttons = node("div", "setup-confirm-actions");
      buttons.append(
        actionButton("btn btn-secondary", ACTION.CONFIRM_BACK, t("confirm.back"), closeConfirm),
        actionButton("btn btn-primary", ACTION.CONFIRM_OK, t("confirm.ok"), () => options.onConfirm({ ...value })),
      );
      box.append(node("h2", "setup-confirm-title", {}, t("confirm.title")), node("p", "setup-confirm-body", {}, t("confirm.body")), buttons);
      layer.append(box);
      return layer;
    }

    function openConfirm() {
      confirm.hidden = false;
      confirm.querySelector(`[data-action="${ACTION.CONFIRM_OK}"]`).focus({ preventScroll: true });
    }

    function closeConfirm() {
      confirm.hidden = true;
      foot.querySelector(`[data-action="${ACTION.CONFIRM}"]`).focus({ preventScroll: true });
    }

    function renderTabs() {
      tabs.replaceChildren(
        ...C.DESIGNER_TABS.map((item) => {
          const button = node(
            "button",
            `setup-tab${item === tab ? ` ${C.CLASS.SELECTED}` : ""}`,
            { type: "button", role: "tab", "aria-selected": item === tab, "data-tab": item },
            t(`designer.tab.${item}`),
          );
          button.addEventListener("click", () => {
            tab = item;
            renderAll();
          });
          return button;
        }),
      );
    }

    function renderGrid() {
      grid.dataset.tab = tab;
      grid.replaceChildren(
        ...optionsFor(tab, value).map((option) => {
          const button = node("button", `setup-option${option.selected ? ` ${C.CLASS.SELECTED}` : ""}`, {
            type: "button",
            title: option.label,
            "aria-label": option.label,
            "aria-pressed": option.selected,
            "data-key": option.key,
          });
          button.append(option.swatch ? swatch(option.swatch) : renderPet(option.preview));
          button.addEventListener("click", () => update(option.apply()));
          return button;
        }),
      );
    }

    function renderMoods() {
      moodList.replaceChildren(
        ...R.MOOD_IDS.map((mood) => {
          const item = node("li", "setup-mood", { "data-mood": mood });
          item.append(renderPet(value, { mood, animated: animated() }), node("span", "setup-mood-label", {}, t(`mood.${mood}`)));
          return item;
        }),
      );
    }

    function renderAll() {
      preview.replaceChildren(renderPet(value, { pose: C.POSE.STAND, label: t("designer.previewLabel") }));
      renderTabs();
      renderGrid();
      renderMoods();
    }

    function update(next) {
      value = S.normalizeAppearance(next);
      renderAll();
    }

    renderAll();

    return Object.freeze({
      getValue: () => ({ ...value }),
      refresh: renderAll,
      destroy: () => root.replaceChildren(),
    });
  }

  NS.designer = Object.freeze({ create, ACTION });
})();
