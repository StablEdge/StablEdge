# 把对话包裹拖进输入框（0.4.6）

本分册只讲**拖拽**这一种放入方式。包裹是什么、清单里怎么声明 `contributions.chat_chips[]`、按钮放入、
输入框和气泡里怎么显示，见「对话包裹」主章节（由另一组提供，并在那里链接本文）。

## 1. 什么时候用

用户在插件界面里按住一张卡片、一页内容或一个结果，拖到主窗口的对话输入框松手，输入框里就多一个
包裹（宿主画的样式，左侧是插件小标记，未签名插件带「未验证」角标）。放进去**不会自动发送**，
用户可以删掉。拖不方便的场景（触屏、键盘操作）请同时提供按钮放入。

## 2. SDK 用法

```ts
const chat = stabledgePlugin().chat;
card.addEventListener("pointerdown", async (event) => {
  if (!chat || event.button !== 0) return;
  try {
    const { inserted } = await chat.startChipDrag(event, {
      chip: "page-card", // 清单 chat_chips[].id，必须已声明
      label: "第 3 页", // 以下都可选，覆盖声明里的默认值
      ref: "page:3",
      text: "第 3 页的摘要……",
      files: ["assets/page-3.png"], // 包内路径
    });
    if (!inserted) showHint("没有放进输入框");
  } catch (error) {
    // 手势不足、包裹未声明、参数不对，见第 5 节
  }
});
```

- 在 `pointerdown` 的处理函数里**同步**调用 `stabledgePlugin.chat.startChipDrag(event, options)`，
  传原始事件。SDK 会捕获指针、转发移动和松手，插件不用自己监听 move / up。
- 返回的 Promise 在拖拽结束后才完成，结果只有 `{ inserted: true | false }`，表示包裹最终是否放进去了
  （主窗口里的界面和独立插件窗口一样）。松手不在输入框上、按了 Esc、切走了窗口、拖得太久，
  都是 `inserted: false`，不是异常。
- 字段的长度上限和清洗由宿主负责，超限由宿主拒绝，不会替你截断；上限见「对话包裹」主章节。
- 旧版宿主没有 `chat`，调用前先判断它在不在。

## 3. 手势与安全

- **开始必须是用户手势。** 宿主经浏览器核实这次按下，插件自报不算数；不是在按下时调用会被拒
  （`PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`）。
- 开始之后的移动、松手、取消不再看手势（浏览器的瞬时激活只在按下后约 5 秒内有效，拖得慢也要能放下），
  而是由宿主核对：同一个界面、同一次拖拽、没超过总时长（20 秒）、没被取消。对不上时返回
  `PLUGIN_CHIP_DRAG_NOT_ACTIVE`，SDK 内部处理掉，插件只会看到 `inserted: false`。
- 插件不能在主窗口里画东西：拖拽时跟随指针的预览由宿主画，样式和输入框里的包裹一致。
- 主窗口内拖拽时，指针还在插件界面里的那一段坐标是插件报给宿主的，宿主无法独立核实；指针出了插件界面
  以后由宿主自己读主窗口的指针。宿主接受这一点，是因为开始必须有手势，结果只是一个看得见、能删除、
  不会自动发送的包裹。

## 4. 落点规则

- 落在**松手时指针所在的那一栏**的输入框；分屏时高亮随指针在各栏之间切换。
- 正在编辑的消息气泡、排队消息的编辑框不接包裹，拖到那里算没放进去。
- 还没有对话的空输入框接不住（附件要复制进对话目录）。
- 松在已有包裹里面或边上时，新包裹挪到那个包裹后面。

## 5. 取消、错误与降级

| 情况 | 结果 |
| --- | --- |
| 松手不在输入框上 | `inserted: false` |
| Esc、窗口失焦或被隐藏、插件界面关掉、拖超过 20 秒、又开了一次拖拽 | 宿主取消，`inserted: false` |
| 独立窗口：松手时主窗口被插件窗口或别的窗口挡住 | 不算命中，`inserted: false` |
| 没有用户手势 | 拒绝，`PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED` |
| `chip` 未声明 | 拒绝，`PLUGIN_CHAT_CHIP_NOT_DECLARED` |
| 参数形状不对（`chip` 为空、`files` 不是字符串数组等） | 拒绝，`PLUGIN_WORKSPACE_INVALID_REQUEST` |

被拒或 `inserted: false` 时不要自动重试；提示用户改用按钮放入即可。

## 6. 两种界面

- **主窗口里的插件界面**（侧栏面板、整页、编辑器标签、标题栏）：按上面的写法即可。
- **独立插件窗口**：可以从独立插件窗口直接拖到主窗口的输入框，调法和结果语义完全一样。区别：
  - 松手由宿主判定：宿主看到系统鼠标左键松开就直接落下。插件窗口的 iframe 收不到窗口外的松手，
    插件不必、也常常无法自己发 end；不要自己监听 pointerup 去补发什么。
  - 落点以系统光标为准，不用插件报的坐标；松手时宿主还会确认左键确实已松开。
  - 插件窗口（包括发起拖拽的这个）或别的窗口挡住主窗口时，这次松手不算命中，宁可不放也不放错。
  - 不支持「拿起再放下」：只有按住拖、松手即结束。
  - 总时长同样是 20 秒。
  - 指针在插件窗口里时预览由插件窗口外壳画，进入主窗口后由主窗口画。
  - 开始时可能被拒：`PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE`（读不到可信光标）、
    `PLUGIN_CHIP_DRAG_RELAY_UNAVAILABLE`（主窗口没响应）、`PLUGIN_CHIP_DRAG_UNSUPPORTED`（当前系统不支持）。
    松手阶段的 `PLUGIN_CHIP_DRAG_END_REJECTED`、`PLUGIN_CHIP_DRAG_SESSION_EXPIRED`、`PLUGIN_CHIP_DRAG_SESSION_MISMATCH`
    由 SDK 内部处理，插件只看到 `inserted: false`。错误码对照 `docs/error-codes.md` 第 59 节。
    遇到这些情况都不要重试，提示用户改用按钮。

## 7. 本地预览（mock）

`installMockPlugin({ chatChips: ["page-card"], onChipDrag: () => ({ inserted: true }) })`：mock 按宿主规则
检查手势和声明，拖拽结局由 `onChipDrag` 决定，缺省 `inserted: false`。
