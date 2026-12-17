/*
 * 桌宠形态的待机与交互：眨眼、呼吸（CSS）、眼珠跟随、30 秒没人理打瞌睡、单击弹跳换闲时表情包、
 * 按住拖动整个窗口、悬停冒短语和小 ✕。Agent 联动只通过 setAgentMood / showNotice 进来。
 * 显示优先级：Agent 表情 > 打瞌睡 > 闲时表情包 > 自己的脸。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const t = NS.t;
  const { renderPet, lookAt, resetLook } = NS.render;
  const POSE_BY_MOOD = Object.freeze({
    [C.MOOD.DRINK]: C.POSE.DRINK,
    [C.MOOD.PHONE]: C.POSE.DRINK,
    [C.MOOD.FISH]: C.POSE.FISH,
    [C.MOOD.FOCUSED]: C.POSE.TABLET_STAND,
  });

  function poseFor(mood) {
    return (mood && POSE_BY_MOOD[mood]) || C.POSE.STAND;
  }

  function pickOther(list, current) {
    const others = list.filter((item) => item !== current);
    const pool = others.length ? others : list;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /** 重新挂类名，连续点击时动画能重播。 */
  function replayClass(element, className, durationMs) {
    element.classList.remove(className);
    void element.getBoundingClientRect();
    element.classList.add(className);
    window.setTimeout(() => element.classList.remove(className), durationMs);
  }

  /**
   * els：pet / action / figure / bubble / close。
   * host：win（window SDK，可为 null）、isAnimated()、isActive()（桌宠形态才响应）、
   * menu（isOpen / isBlocking / contains）、openMenu()、closePet()、flashHint(text)。
   */
  function create(els, host) {
    const state = {
      appearance: NS.storage.defaultAppearance(),
      quiet: false,
      idleMood: null,
      agentMood: null,
      sleeping: false,
      noticeClick: null,
      noticeActive: false,
      drag: null,
      draggedThisPress: false,
    };
    const timers = { blink: 0, sleep: 0, idleMood: 0, agent: 0, phrase: 0, bubble: 0, close: 0 };
    const clear = (name) => window.clearTimeout(timers[name]);
    const svg = () => els.figure.querySelector("svg");

    function draw() {
      const agent = state.agentMood;
      const mood = agent || (state.sleeping ? null : state.idleMood);
      const appearance = state.sleeping && !agent ? { ...state.appearance, eyes: C.SLEEP_EYES } : state.appearance;
      const tablet = agent === C.MOOD.FOCUSED ? C.FOCUSED_TABLET_PROGRESS : null;
      const figure = renderPet(appearance, { mood, pose: poseFor(mood), tablet, animated: host.isAnimated() });
      els.figure.replaceChildren(figure);
    }

    function setSleeping(sleeping) {
      if (state.sleeping === sleeping) return;
      state.sleeping = sleeping;
      els.pet.classList.toggle(C.CLASS.SLEEPING, sleeping);
      draw();
    }

    /** 任何互动都叫醒并重新计时；安静模式和 Agent 正在忙时不打瞌睡。 */
    function poke() {
      setSleeping(false);
      clear("sleep");
      if (state.quiet || state.agentMood) return;
      timers.sleep = window.setTimeout(() => setSleeping(true), C.IDLE_SLEEP_MS);
    }

    function scheduleBlink() {
      clear("blink");
      const wait = C.BLINK_MIN_MS + Math.random() * (C.BLINK_MAX_MS - C.BLINK_MIN_MS);
      timers.blink = window.setTimeout(() => {
        blinkOnce();
        if (Math.random() < C.DOUBLE_BLINK_CHANCE) window.setTimeout(blinkOnce, C.DOUBLE_BLINK_GAP_MS);
        scheduleBlink();
      }, wait);
    }

    function blinkOnce() {
      if (state.sleeping || !host.isAnimated()) return;
      els.figure.classList.add(C.CLASS.BLINK);
      window.setTimeout(() => els.figure.classList.remove(C.CLASS.BLINK), C.BLINK_HOLD_MS);
    }

    function bounce() {
      if (host.isAnimated()) replayClass(els.action, C.CLASS.BOUNCE, C.BOUNCE_MS);
    }

    function hideNotice() {
      clear("bubble");
      state.noticeActive = false;
      state.noticeClick = null;
      els.bubble.classList.remove(C.CLASS.SHOW, C.CLASS.CLICKABLE);
      els.bubble.removeAttribute("title");
      els.pet.classList.remove(C.CLASS.HAS_BUBBLE);
    }

    function showBubble(text, onClick) {
      clear("bubble");
      clear("phrase");
      els.bubble.textContent = text;
      els.bubble.classList.add(C.CLASS.SHOW);
      els.bubble.classList.toggle(C.CLASS.CLICKABLE, Boolean(onClick));
      // 气泡和头顶道具在同一块地方，气泡优先：道具先藏起来。
      els.pet.classList.add(C.CLASS.HAS_BUBBLE);
      if (onClick) els.bubble.title = t("ask.revealHint");
      else els.bubble.removeAttribute("title");
    }

    /** Agent 的提示：安静模式也显示（是用户自己问的）；holdMs 为空时一直留着，直到下一条。 */
    function showNotice(text, { holdMs = null, onClick = null } = {}) {
      showBubble(text, onClick);
      state.noticeActive = true;
      state.noticeClick = onClick;
      if (holdMs) timers.bubble = window.setTimeout(hideNotice, holdMs);
    }

    function showPhrase() {
      if (state.quiet || state.noticeActive || host.menu.isOpen()) return;
      const index = 1 + Math.floor(Math.random() * C.PHRASE_COUNT);
      showBubble(t(`phrase.${index}`), null);
      timers.bubble = window.setTimeout(hideNotice, C.PHRASE_SHOW_MS);
    }

    function setAgentMood(mood, { holdMs = null } = {}) {
      clear("agent");
      state.agentMood = mood || null;
      setSleeping(false);
      draw();
      if (mood && holdMs) {
        timers.agent = window.setTimeout(() => setAgentMood(null), holdMs);
      }
      if (!mood) poke();
    }

    function setIdleMood(mood) {
      clear("idleMood");
      state.idleMood = mood;
      draw();
      if (mood) timers.idleMood = window.setTimeout(() => setIdleMood(null), C.IDLE_MOOD_HOLD_MS);
    }

    function showClose() {
      clear("close");
      els.close.classList.add(C.CLASS.SHOW);
    }

    function hideCloseLater() {
      clear("close");
      timers.close = window.setTimeout(() => els.close.classList.remove(C.CLASS.SHOW), C.CLOSE_HIDE_MS);
    }

    /*
     * 按下后移动超过阈值才调 startDragging：原生拖动会接管鼠标，在 pointerdown 里直接调就收不到单击了。
     */
    function onPointerDown(event) {
      poke();
      if (event.button !== C.BUTTON_PRIMARY || host.menu.isBlocking()) return;
      state.drag = { x: event.clientX, y: event.clientY, started: false };
      state.draggedThisPress = false;
    }

    function onPointerMove(event) {
      if (!host.isActive() || host.menu.isOpen()) return;
      poke();
      if (!state.sleeping) lookAt(svg(), event.clientX, event.clientY);
      const drag = state.drag;
      if (!drag || drag.started || !host.win) return;
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < C.DRAG_THRESHOLD_PX) return;
      drag.started = true;
      state.draggedThisPress = true;
      host.win.startDragging().catch(() => {});
    }

    function onClick() {
      // pointerup 先于 click 清掉 drag，所以用单独的标志判断这次按下有没有拖动过。
      if (state.draggedThisPress || host.menu.isBlocking()) return;
      poke();
      bounce();
      if (!state.agentMood) setIdleMood(pickOther(C.IDLE_MOODS, state.idleMood));
    }

    function onEnter() {
      poke();
      if (host.menu.isOpen()) return;
      els.pet.classList.add(C.CLASS.HOVER);
      showClose();
      clear("phrase");
      timers.phrase = window.setTimeout(showPhrase, C.PHRASE_DELAY_MS);
    }

    function onLeave() {
      els.pet.classList.remove(C.CLASS.HOVER);
      clear("phrase");
      hideCloseLater();
    }

    function onMenuToggle(open) {
      state.drag = null;
      if (!open) return;
      clear("phrase");
      if (!state.noticeActive) hideNotice();
      els.pet.classList.remove(C.CLASS.HOVER);
      els.close.classList.remove(C.CLASS.SHOW);
      resetLook(svg());
    }

    function bind() {
      els.pet.addEventListener("pointerdown", onPointerDown);
      document.addEventListener("pointermove", onPointerMove);
      document.addEventListener("pointerup", () => (state.drag = null));
      els.pet.addEventListener("click", onClick);
      els.pet.addEventListener("pointerenter", onEnter);
      els.pet.addEventListener("pointerleave", onLeave);
      document.addEventListener("pointerleave", () => resetLook(svg()));
      document.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (!host.isActive() || host.menu.contains(event.target)) return;
        void host.openMenu();
      });
      els.bubble.addEventListener("click", () => {
        if (state.noticeClick) state.noticeClick();
      });
      els.close.addEventListener("pointerdown", (event) => event.stopPropagation());
      els.close.addEventListener("click", (event) => {
        event.stopPropagation();
        host.closePet();
      });
      els.close.addEventListener("pointerenter", showClose);
    }

    els.pet.setAttribute("aria-label", t("pet.label"));
    els.close.setAttribute("aria-label", t("pet.close"));
    bind();
    scheduleBlink();

    return Object.freeze({
      setAppearance(appearance, quiet) {
        state.appearance = { ...appearance };
        state.quiet = quiet === true;
        state.idleMood = null;
        draw();
        poke();
      },
      setQuiet(quiet) {
        state.quiet = quiet;
        if (quiet && !state.noticeActive) hideNotice();
        poke();
      },
      isQuiet: () => state.quiet,
      getAgentMood: () => state.agentMood,
      setAgentMood,
      showNotice,
      hideNotice,
      onMenuToggle,
      redraw: draw,
    });
  }

  NS.pet = Object.freeze({ create, poseFor });
})();
