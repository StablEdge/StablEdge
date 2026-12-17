# stabledge-me

## 中文

StablEdge Me 终端版的 npm 安装方式。

```sh
npm i -g stabledge-me
seme
```

- 这个包只是一个很小的启动器。第一次运行时，它从 [GitHub 发行页](https://github.com/stabledge/stabledge/releases)下载与本包**同一版本**的终端版压缩包，按同一发行版里的 `SHA256SUMS.txt` 核对 sha256、检查数字签名，然后解压到 `%LOCALAPPDATA%\StablEdge Me\npm-runtime\` 再运行。之后再运行就不联网，直接启动。
- 目前只支持 Windows x64（Windows 10 1803 及以上），需要 Node.js 18 或更高版本。
- 需要代理时设置 `HTTPS_PROXY`（只支持 `http://` 代理），不走代理的地址写进 `NO_PROXY`。
- 更新：`npm update -g stabledge-me`。通过 npm 安装的终端版不会自己在应用内更新。
- 启动器自己的命令：`seme --npm-repair` 删掉当前版本的缓存并重新下载；`seme --npm-where` 打印缓存目录；`seme --npm-help` 显示说明。其他参数都原样交给终端版。
- 卸载：`npm uninstall -g stabledge-me`，然后手动删除 `seme --npm-where` 打印的缓存目录。
- 许可：FSL-1.1-ALv2，见包里的 LICENSE 和 NOTICE。

## English

The npm distribution of the StablEdge Me terminal edition.

```sh
npm i -g stabledge-me
seme
```

- This package is a small launcher. On first run it downloads the terminal archive of the **same version** as this package from [GitHub Releases](https://github.com/stabledge/stabledge/releases), checks its sha256 against `SHA256SUMS.txt` of the same release and verifies the digital signatures, unpacks it to `%LOCALAPPDATA%\StablEdge Me\npm-runtime\` and starts it. Later runs start it directly without network access.
- Windows x64 only for now (Windows 10 1803 or later); Node.js 18 or later is required.
- Behind a proxy, set `HTTPS_PROXY` (only `http://` proxies are supported); hosts that must bypass it go to `NO_PROXY`.
- Update with `npm update -g stabledge-me`. A terminal edition installed through npm does not update itself.
- Launcher commands: `seme --npm-repair` deletes the cached copy of this version and downloads it again; `seme --npm-where` prints the cache directory; `seme --npm-help` shows help. All other arguments go to the terminal edition unchanged.
- Uninstall with `npm uninstall -g stabledge-me`, then delete the cache directory printed by `seme --npm-where` by hand.
- License: FSL-1.1-ALv2, see LICENSE and NOTICE in the package.
