# 验签测试文件（更新安装小程序单测用）

打包会话 11-23 12:45 在 Linux 笔记本上做的。**全是一次性的测试密钥，和发版密钥没有任何关系。** 私钥没有留下：甲、乙的做完就删了，丙的只在内存里待过。所以这组文件不能重做出一模一样的，要换就整组重做（`mk_helper_fixtures.sh`）。

## 文件

公钥和签名都是 Tauri 更新用的那种写法：minisign 文本整个再做一次 base64，一行，**末尾没有换行**（发版工具出的就没有，脚本算的照着做）。

| 文件 | 是什么 | 谁出的 |
|---|---|---|
| `payload.bin` | 被签的小文件，4099 字节，第 i 个字节是 `(i × 31 + 7) % 251` | `make-fixtures.mjs payload` |
| `pubkey-a.txt` | 公钥甲 | `tauri signer generate`（tauri-cli 2.10.1，和发版同一个工具）|
| `payload.sig-a-prehashed.txt` | 甲对小文件的签名，预哈希格式 | `tauri signer sign`，同上 |
| `pubkey-b.txt` | 公钥乙，只有公钥，没有它的签名 | `tauri signer generate` |
| `pubkey-c.txt` | 公钥丙 | `make-fixtures.mjs script-key` 算的 |
| `payload.sig-c-prehashed.txt` | 丙对小文件的签名，预哈希格式 | 同上 |
| `payload.sig-c-legacy.txt` | 丙对小文件的签名，**老格式** | 同上 |
| `make-fixtures.mjs` | 上面那个脚本，只用 `node:crypto` | — |
| `SHA256SUMS` | 以上各文件的校验值 | — |

为什么有丙：发版工具出不了老格式，只能自己按格式算。丙另出一份预哈希签名，是为了证明脚本算的格式是对的（验签库认它）；这样老格式那份被拒，就能确定是因为格式，不是因为签名本身算错了。

## 各种组合该得到什么

用小程序要用的同一个库、同一个版本（`minisign-verify` 0.2.5）核过，11-23 在 Windows 本机跑的，8 条都和预期一样（小程序 `verify-rs/`，离线编的）。「流式」是 `verify_stream`，每次喂 1000 字节；「整块」是 `verify`。

| 公钥 | 签名 | 文件 | 怎么验 | 结果 |
|---|---|---|---|---|
| 甲 | 甲（工具出的）| 原样 | 流式 | 通过 |
| 甲 | 甲 | 原样 | 整块 | 通过 |
| 甲 | 甲 | 正中间那个字节（下标 2049）最低位翻转 | 流式 | `InvalidSignature` |
| 乙 | 甲 | 原样 | 流式 | `UnexpectedKeyId` |
| 丙 | 丙，预哈希 | 原样 | 流式 | 通过 |
| 丙 | 丙，老格式 | 原样 | 流式 | `UnsupportedLegacyMode` |
| 丙 | 丙，老格式 | 原样 | 整块，不许老格式 | `UnexpectedAlgorithm` |
| 丙 | 丙，老格式 | 原样 | 整块，允许老格式 | 通过（证明这份老格式签名本身是对的）|

另外用不依赖任何 minisign 库的办法（`make-fixtures.mjs verify`）在笔记本上核过一遍，结论一样。

「签名字符串不是 base64」那条用例不需要文件，测试里随手写一个就行。

## 注意

- 工具出的签名 396 字节；真包的是 416、420 字节，差在可信注释里的文件名长短。
- 改任何一个文件都会让 `SHA256SUMS` 对不上。进仓库时请确认没有被换行符转换动过（`payload.bin` 是二进制；几个 `.txt` 末尾本来就没有换行）。
