/*
 * 「问它一句」：经 agent.lite 以用户名义发一轮 Agent Lite 对话，按 agent.lite.run 事件换表情。
 * 边界：插件只能感知自己发起的对话（agent.lite.run 只发给发起的界面实例，threads.list 只列
 * 本插件建的对话），用户在主窗口里的普通对话一概看不到，所以桌宠只对自己问的那一句有反应。
 * SDK 没有 agent.lite、或用户没授予 agent.lite 时 available 为假，菜单里不出现入口。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const S = NS.storage;
  const t = NS.t;
  const WHITESPACE = /\s+/g;

  function errorCode(error) {
    if (!error || typeof error !== "object") return "";
    return String(error.code || (error.error && error.error.code) || "");
  }

  /** 回复取前 REPLY_PREVIEW_CHARS 个字（按字符而不是 UTF-16 单元，免得切坏表情符号）。 */
  function replyPreview(text) {
    const flat = typeof text === "string" ? text.replace(WHITESPACE, " ").trim() : "";
    const chars = Array.from(flat);
    if (chars.length <= C.REPLY_PREVIEW_CHARS) return flat;
    return chars.slice(0, C.REPLY_PREVIEW_CHARS).join("") + C.ELLIPSIS;
  }

  /**
   * deps：api（stabledgePlugin）、granted（ready() 给的 granted_permissions）、
   * pet（setAgentMood(mood, { holdMs }) / showNotice(text, { holdMs, onClick }) / hideNotice()）。
   */
  function create({ api, granted, pet }) {
    const lite = api && api.agent && api.agent.lite;
    const permitted = Array.isArray(granted) && granted.includes(C.PERMISSION_AGENT_LITE);
    const available = Boolean(lite && typeof lite.send === "function" && permitted);
    let threadId = null;
    let threadLoaded = false;
    let lastThreadId = null;
    let waitingShown = false;

    function remember(id) {
      if (typeof id !== "string" || !id) return;
      lastThreadId = id;
      if (id === threadId) return;
      threadId = id;
      void S.saveThreadId(api, id);
    }

    /** reveal 必须在用户点击里同步发起，宿主会核实这次点击。 */
    function revealLast() {
      pet.hideNotice();
      if (!lastThreadId || typeof lite.reveal !== "function") return;
      lite.reveal(lastThreadId).catch(() => {});
    }

    function notice(key, holdMs, text) {
      pet.showNotice(text || t(key), { holdMs, onClick: lastThreadId ? revealLast : null });
    }

    function clearWaiting() {
      if (!waitingShown) return;
      waitingShown = false;
      pet.hideNotice();
    }

    function sendOnce(message) {
      const thread = threadId
        ? { kind: C.THREAD_ID, thread_id: threadId }
        : { kind: C.THREAD_NEW, title: t("ask.threadTitle") };
      return lite.send({ message, thread });
    }

    function sendFailed(error) {
      const unavailable = errorCode(error) === C.ERROR_AGENT_UNAVAILABLE;
      pet.setAgentMood(C.MOOD.LEFT, { holdMs: C.RESULT_MOOD_HOLD_MS });
      pet.showNotice(t(unavailable ? "ask.unavailable" : "ask.sendFailed"), { holdMs: C.NOTICE_SHOW_MS });
    }

    /** 宿主要等受理才返回（最长约 90 秒），期间不自己设超时重发，否则会多发一轮。 */
    async function send(message) {
      if (!available || !message) return;
      pet.setAgentMood(C.MOOD.THINKING);
      pet.showNotice(t("ask.sending"), { holdMs: C.NOTICE_SHOW_MS });
      if (!threadLoaded) {
        threadId = await S.loadThreadId(api);
        threadLoaded = true;
      }
      try {
        remember((await sendOnce(message)).thread_id);
      } catch (error) {
        if (errorCode(error) !== C.ERROR_THREAD_NOT_FOUND || !threadId) {
          sendFailed(error);
          return;
        }
        // 用户把上次那条对话删了：忘掉它，新开一条再发一次。
        threadId = null;
        await S.saveThreadId(api, null);
        try {
          remember((await sendOnce(message)).thread_id);
        } catch (retryError) {
          sendFailed(retryError);
        }
      }
    }

    function handleRunEvent(payload) {
      if (!payload || typeof payload !== "object") return;
      remember(payload.thread_id);
      const P = C.PHASE;
      switch (payload.phase) {
        case P.QUEUED:
        case P.STARTED:
          clearWaiting();
          pet.setAgentMood(C.MOOD.THINKING);
          break;
        case P.TOOL:
          clearWaiting();
          pet.setAgentMood(payload.status === C.TOOL_STARTED ? C.MOOD.FOCUSED : C.MOOD.THINKING);
          break;
        case P.WAITING:
          waitingShown = true;
          pet.setAgentMood(C.MOOD.QUEUED);
          notice("ask.waiting", null);
          break;
        case P.COMPLETED:
          waitingShown = false;
          pet.setAgentMood(C.MOOD.ALMOST, { holdMs: C.RESULT_MOOD_HOLD_MS });
          notice("ask.doneEmpty", C.REPLY_SHOW_MS, replyPreview(payload.text));
          break;
        case P.FAILED:
        case P.REJECTED:
          waitingShown = false;
          pet.setAgentMood(C.MOOD.LEFT, { holdMs: C.RESULT_MOOD_HOLD_MS });
          notice("ask.failed", C.NOTICE_SHOW_MS);
          break;
        case P.STOPPED:
          waitingShown = false;
          pet.setAgentMood(null);
          pet.hideNotice();
          break;
        default:
          break;
      }
    }

    if (available && api.events && typeof api.events.on === "function") {
      api.events.on(C.EVENT_AGENT_RUN, handleRunEvent);
    }

    return Object.freeze({ available: () => available, send, handleRunEvent });
  }

  NS.ask = Object.freeze({ create, replyPreview });
})();
