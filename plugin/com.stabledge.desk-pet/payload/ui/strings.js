/*
 * 界面文案的中文底稿与取词函数。宿主按 plugin.json 的 i18n 下发词表（payload/i18n/*.json），
 * 这里的中文只在词表缺词或旧宿主没有 i18n 接口时兜底，所以和 zh-CN.json 保持一致。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const PLACEHOLDER = /\{(\w+)\}/g;

  const STRINGS = Object.freeze({
    "app.title": "桌宠",
    "designer.title": "设计我的形象",
    "designer.hint": "挑一个预设，或者自己搭配形状、颜色和五官。",
    "designer.shuffle": "随机",
    "designer.tab.presets": "官方预设",
    "designer.tab.shape": "形状",
    "designer.tab.color": "颜色",
    "designer.tab.eyes": "眼睛",
    "designer.tab.mouth": "嘴巴",
    "designer.option": "{part} {index}",
    "designer.moods": "干活时的表情",
    "designer.confirm": "就它了",
    "designer.cancel": "取消",
    "designer.previewLabel": "我的桌宠",
    "confirm.title": "就定它了？",
    "confirm.body": "确认后形象会固定下来，以后只能在右键菜单里「重新设计形象」。",
    "confirm.ok": "确认",
    "confirm.back": "再想想",
    "preset.excited": "兴奋",
    "preset.joyful": "快乐",
    "preset.grateful": "感恩",
    "preset.energized": "元气",
    "preset.sensitive": "敏感",
    "preset.curious": "好奇",
    "preset.bored": "无聊",
    "preset.stressed": "紧绷",
    "preset.serious": "严肃",
    "preset.shy": "害羞",
    "preset.calm": "平静",
    "preset.guilty": "心虚",
    "preset.sunny": "阳光",
    "preset.sweet": "甜心",
    "preset.playful": "调皮",
    "preset.startled": "受惊",
    "mood.thinking": "想思路",
    "mood.focused": "专注",
    "mood.almost": "快好了",
    "mood.queued": "有新消息",
    "mood.drink": "喝水",
    "mood.phone": "玩手机",
    "mood.fish": "摸鱼",
    "mood.left": "离开",
    "menu.label": "桌宠菜单",
    "menu.ask": "问它一句",
    "menu.quietOn": "安静一会儿",
    "menu.quietOff": "恢复说话",
    "menu.redesign": "重新设计形象",
    "menu.close": "关闭桌宠",
    "redesign.title": "重新设计形象？",
    "redesign.body": "会打开设计界面；在那里点「取消」可以回到现在的样子。",
    "redesign.ok": "去设计",
    "redesign.cancel": "取消",
    "ask.title": "问它一句",
    "ask.placeholder": "想问 Agent 什么？",
    "ask.send": "发送",
    "ask.cancel": "取消",
    "ask.threadTitle": "桌宠",
    "ask.sending": "收到，我去问问…",
    "ask.waiting": "需要你去主窗口处理",
    "ask.failed": "哎呀，没问成",
    "ask.unavailable": "主窗口没开，先打开 StablEdge 吧",
    "ask.sendFailed": "没发出去，稍后再试",
    "ask.doneEmpty": "回好了，点我去看看",
    "ask.revealHint": "点我打开这段对话",
    "pet.label": "桌宠：单击换个动作，按住拖动，右键打开菜单",
    "pet.close": "关闭",
    "hint.noWindowApi": "宿主没有提供窗口接口，暂时不能拖动",
    "hint.opaque": "透明没生效，先用主题底色显示",
    "hint.saveFailed": "形象没存上，下次打开要重新设计",
    "phrase.1": "今天也一起加油！",
    "phrase.2": "需要帮忙吗？",
    "phrase.3": "喝口水歇一下",
    "phrase.4": "摸摸头 (｡･ω･｡)",
    "phrase.5": "冲鸭！",
    "phrase.6": "别忘了提交哦",
    "phrase.7": "你今天超棒的",
    "phrase.8": "右键可以问我问题",
  });

  function fill(text, vars) {
    if (!vars) return text;
    return text.replace(PLACEHOLDER, (whole, name) => (name in vars ? String(vars[name]) : whole));
  }

  /** 先查宿主词表，再用中文底稿；都没有时返回 key 本身，方便发现漏词。 */
  function t(key, vars) {
    const fallback = STRINGS[key] ?? key;
    const i18n = window.stabledgePlugin && window.stabledgePlugin.i18n;
    let text = fallback;
    if (i18n && typeof i18n.t === "function") {
      const translated = i18n.t(key, fallback);
      if (typeof translated === "string" && translated) text = translated;
    }
    return fill(text, vars);
  }

  NS.STRINGS = STRINGS;
  NS.t = t;
})();
