# 主流程测试用的两份假包

Linux 规划会话 11-23 在 Windows 开发机上做的。**全是一次性的测试密钥，和发版密钥没有任何关系**，私钥只在生成脚本的内存里待过，没有写到任何地方。

上一级目录那组文件（打包会话做的）里被签的小文件开头不是 deb 也不是 rpm 的文件头，主流程走到「认类型」那一步就停了。要测后面的步骤，需要一份「签名验得过、开头是 deb 或 rpm 文件头」的文件，所以另做了这两份。

## 文件

| 文件 | 是什么 | 怎么来的 |
|---|---|---|
| `fake-deb.bin` | 520 字节：deb 的文件头 `!<arch>\n`，后面 512 个填充字节 | `make-fake-packages.py` |
| `fake-rpm.bin` | 516 字节：rpm 的文件头 `ED AB EE DB`，后面 512 个填充字节 | 同上 |
| `pubkey-deb.txt`、`fake-deb.sig.txt` | 一把新密钥的公钥，和它对 `fake-deb.bin` 的预哈希签名 | `../make-fixtures.mjs script-key`，原名 `payload.sig-deb-prehashed.txt` |
| `pubkey-rpm.txt`、`fake-rpm.sig.txt` | 另一把新密钥的公钥，和它对 `fake-rpm.bin` 的预哈希签名 | 同上，原名 `payload.sig-rpm-prehashed.txt` |
| `make-fake-packages.py` | 生成两份假包的脚本 | — |

它们不是真的包：除了开头的文件头，内容没有意义。主流程测试里，查询包信息的命令由假的系统接口回答，真正被读的只有文件头和验签时的全部字节。

两份假包各用一把密钥，是因为生成脚本一次只给一个文件签名；测试里按用哪份假包传对应的公钥。

## 核过的

用 `../make-fixtures.mjs verify`（不依赖任何 minisign 库）核过：两份各自 `format=prehashed key_id=match signature=ok global=ok`；拿 deb 那把公钥去对 rpm 的签名是 `key_id=mismatch`。

没用小程序实际用的验签库核过（开发机上不跑测试），以容器里的单测结果为准。

## 注意

- 这个目录不做换行转换（仓库根 `.gitattributes`）。两个 `.bin` 是二进制；四个 `.txt` 各一行，末尾没有换行。
- 要换就整组重做：私钥没有留下。
