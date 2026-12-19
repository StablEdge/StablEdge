# 沙箱启动器的 AppArmor 配置和 deb 安装脚本

Ubuntu 24.04 上普通程序默认不许建 user namespace，bubblewrap 因此起不来。系统的放行办法是给
某个固定路径的程序挂一份 AppArmor 配置，里面只写一条 `userns,`（flatpak、chrome 用的都是这种写法）。
这个目录就是给 `/usr/bin/stabledge-sandbox` 准备的那一份，以及负责装卸它的 deb 脚本。

**状态：打包会话已接进 deb**（分支 `linux/gui-pkg`，它 11-20 17:42 告知的提交是 `7b89ff0b2`；这边没有看过
那边的代码，两个分支也还没合到一起）。包名是 `stabledge`。两个脚本没有以 root 在真实系统上执行过，见最后一节。

包检查对两个脚本是逐字比的：改脚本内容之前先告诉打包会话。

## 文件

| 文件 | 用途 | 装到哪 |
|---|---|---|
| `stabledge-sandbox` | AppArmor 配置 | 包里放 `/usr/share/stabledge/apparmor/stabledge-sandbox`；由 postinst 在需要的系统上复制到 `/etc/apparmor.d/` |
| `deb-postinst.sh` | deb 的 postinst | 包的控制区 |
| `deb-postrm.sh` | deb 的 postrm | 包的控制区 |
| `sim-test.sh` | 两个脚本的模拟测试 | 不进包 |

两个安装脚本的注释和输出都用英文：它们会原样落到用户机器的 `/var/lib/dpkg/info/` 下，以 root 执行，
看它们的是各国的系统管理员。这份说明和 `sim-test.sh` 不进包，用中文。

配置不直接放进包的 `/etc/apparmor.d/`：`abi <abi/4.0>` 和 `userns` 规则是 AppArmor 4.0 的写法，
Ubuntu 22.04（3.0.4）、Debian 12 上这个文件出现在那个目录里，系统加载配置时会报错（按版本推的，没实测）。rpm 不带这些：Fedora 用 SELinux，不用 AppArmor。

## postinst 的规则

三项前提都满足才动手，否则什么都不改、什么都不打印：`/etc/apparmor.d/abi/4.0` 存在；有
`apparmor_parser` 且 AppArmor 已启用；`kernel.apparmor_restrict_unprivileged_userns` 是 1。
只看机制本身，不看发行版名字。

| `/etc/apparmor.d/stabledge-sandbox` 的情况 | 做什么 |
|---|---|
| 不存在（首次安装，或者用户把文件删了） | 装上包里的，记下哈希。要停用请用 `disable/` 下的链接，直接删文件的话下次升级会装回来 |
| 和包里的一样 | 不动 |
| 和上次装的一样（用户没改过） | 换成包里的，记下新哈希 |
| 其余（用户改过，或者没有记录） | 保留现有的；包里的存成同名加 `.dpkg-dist`，打印一行。这一行分两种说法：有记录但对不上，说「改过，所以保留」；没有记录，说「没有安装记录，所以保留现有的」（没有记录时脚本分不清改没改过，不说成改过） |

- 哈希记在 `/var/lib/stabledge/apparmor-profile.sha256`。文件已经放好、只是哈希记不下来时，仍然加载，只警告；
  下次升级因为没有记录，会按「用户改过」保留现有的那份。
- 之后只对 `/etc/apparmor.d/stabledge-sandbox` 调 `apparmor_parser -r`（原地替换，旧程序还在运行时也安全）。
  `.dpkg-dist` 结尾的文件按目录加载时会被跳过，但把它的文件名直接传给解析器是会真加载的，所以绝不这么调。
- `/etc/apparmor.d/disable/stabledge-sandbox` 存在时不加载：管理员关掉的东西，升级不重新打开。
- 升级时换上的新版加载失败：把原来那份放回去、重新记它的哈希并加载，警告一行。原来那份是好用的，下面的约定
  保证新启动器能配它用；哈希记回旧的，所以下次升级会再试着换。换之前的那份临时存成同名加 `.dpkg-bak`，
  这个结尾 AppArmor 按目录加载时会跳过（只读过上游名单，没实测），脚本结束前一定清掉。
- 首次安装时包里的那份加载失败（没有旧的可以放回）：删掉刚装的文件并警告。AppArmor 4.0 开机时整个目录
  一起加载，一份坏配置会让整体报错。
- 用户改过的那份加载失败：不删，只警告。
- 任何一步失败都不让安装失败。配置没装上时，需要沙箱的功能会被拒绝执行，不会改成不带沙箱运行。

## 前提在安装之后才满足怎么办

三项前提只在安装、升级的那一刻看一次。下面两种情况配置不会自己装上，沙箱会报 `SBX_USERNS_APPARMOR`：

- 安装时 `kernel.apparmor_restrict_unprivileged_userns` 是 0，后来被打开。
- 在 Ubuntu 22.04 上装好，后来整机升级到 24.04。

补救办法是把安装后脚本重跑一次。下次升级我们的包时它也会自动重跑。候选命令有两条，**都还没有真跑过**
（要 sudo，包也没装过），实测后只留一条，宿主的提示用同一条。包名 `stabledge` 是打包会话 11-20 从打出的包里
读到的：

```sh
sudo dpkg-reconfigure stabledge
sudo sh /var/lib/dpkg/info/stabledge.postinst configure
```

第一条是首选。打包会话 11-20 读了 Ubuntu 24.04 上这个命令的源码（debconf 1.5.86），没有真跑：

- 它依次跑 `prerm upgrade <版本>`、`preinst upgrade <版本>`、`config reconfigure <版本>`、
  `postinst configure <版本>`，哪个脚本不存在就跳过。我们的包只有 postinst、postrm，所以实际只执行 postinst。
  **以后给包加 prerm、preinst 时要记得这条补救命令也会跑到它们。**
- 重跑时 postinst 的第二个参数是当前已装的版本。我们的 postinst 只看第一个参数是不是 `configure`，
  不读第二个，首次安装还是升级是按 `/etc/apparmor.d/` 下文件的实际情况判断的，所以这条路按脚本读下来
  走得通（`sim-test.sh` 里没有专门模拟这种调用）。
- 包必须是「已正常安装」的状态；装到一半坏掉的包会被拒绝，要加 `--force`。那种情况该先修好安装，
  这里不建议用户加。

第二条是直接调脚本，路径按 dpkg 的惯例写的，留作第一条实测不通时的备选。

不去掉第 3 项前提（限制没开也装）的原因：那样会在不需要的机器上改系统安全配置，而且解决不了第二种情况。

## postrm 的规则

| 调用 | 做什么 |
|---|---|
| `upgrade` 等 | 不动。配置在升级全程保持加载 |
| `remove` | 从内核卸掉；文件没改过就删，改过的改名成同名加 `.dpkg-old` 留着并打印一行；清 AppArmor 的缓存条目 |
| `purge` | 我们放的全删：配置、`.dpkg-dist`、`.dpkg-old`、哈希记录；另删更新安装小程序的缓存目录（见下） |

`/etc/apparmor.d/local/`、`disable/` 下的东西是用户的，任何时候都不动。

`purge` 时顺带删的那个目录和 AppArmor 无关，放在这个脚本里是因为 deb 只有这一个卸载后脚本：
`/var/cache/stabledge` 是更新安装小程序（`src-tauri/update-helper`）头一次运行时建的，归 root，里面是它装过的安装包，
不在包的清单里，没有别的东西会删它。`remove`、`upgrade` 时不动（升级时小程序可能正从里面装包）；
那个位置上如果是符号链接，不跟、不删。rpm 那边由 `src-tauri/linux/rpm-postun.sh` 在真卸载时删。
模拟测试覆盖了这几种情形；带这一段的脚本还没在真的 dpkg 下跑过。

已知的小缺口：用户改过的那份如果已经解析不了，卸载时 `apparmor_parser -R` 会失败，配置留在内核里直到重启。
它登记的路径上那时已经没有程序，所以不处理。

## 约定：新启动器必须能在所有发过的旧配置下工作

用户改过配置时升级不会替换它，所以某台机器上可能长期留着旧版配置。启动器对这份配置只依赖两样：
登记的路径是 `/usr/bin/stabledge-sandbox`，以及准许建 user namespace。新版启动器不得多依赖别的。
哪一版确实做不到，那一版的 postinst 必须改成强制替换（旧的另存），并当场打印说明，不能悄悄保留一份
会让沙箱失效的旧配置。启动器路径也因此不能改。

## 打包接线（打包会话做；它 11-20 17:42 告知已接，下面是当时给它的要求，留作对照）

启动器本身也由打包会话在出包时按锁文件静态编译，deb、rpm 都装到 `/usr/bin/stabledge-sandbox`（它告知的
提交是 `780a91502`）。宿主按这个固定路径找启动器（`src-tauri/src/security/sandbox/linux.rs` 的
`LAUNCHER_PATH`），不查 PATH，也不找主程序同目录。

1. 把 `stabledge-sandbox` 装到 `/usr/share/stabledge/apparmor/stabledge-sandbox`，权限 644，只进 deb。
2. deb 的 postinst、postrm 指向本目录的两个脚本（Tauri 的配置项 `bundle.linux.deb.postInstallScript`、
   `postRemoveScript`；名字由打包会话 11-20 对着 Tauri CLI 2.10.1 自带的配置说明核过）。
3. `scripts/linux/package-constants.mjs` 的 `REGISTERED_HOOKS` 里给 deb 登记这两项，值是这两个脚本
   相对仓库根的路径：

   ```js
   [PKG_KIND.DEB]: {
     postinst: "src-tauri/sandbox-launcher/apparmor/deb-postinst.sh",
     postrm: "src-tauri/sandbox-launcher/apparmor/deb-postrm.sh",
   },
   ```

4. 包不要把 `/etc/apparmor.d/stabledge-sandbox` 声明成自己的文件或 conffile，它由脚本管。

## 验证状态

| 项 | 状态 |
|---|---|
| 升级逻辑 | `bash sim-test.sh`：99 项断言全过（11-20 17:48，Ubuntu 24.04，`sh` 是 dash）。假根目录加解析器替身，不是真实系统 |
| 配置的语法 | `apparmor_parser 4.0.1` 解析并编译通过（没加载进内核）；故意写坏的对照被拒绝 |
| 同样写法的配置能放行 bubblewrap | 11-13、11-20 用测试名字和测试路径实测过（装了即卸） |
| `.dpkg-dist`、`.dpkg-new` 按目录加载时被跳过 | 4.0.1 实测；3.0.4 只读过上游源码（名单相同） |
| **两个脚本以 root 真跑** | 虚拟机里做了，经真的 dpkg 只验了首次安装。① 11-20 21:58 在 24.04 虚拟机里用虚拟机的 root **按 dpkg 的参数手工调脚本**：首次安装、没改过升级、改过后升级、卸载、清除、`disable/` 下有链接时升级和重装、删掉链接再配置，每一步都看了内核里实际加载的名单，结果表在 docs/Linux沙箱已验证系统.md 的 3.1。② 11-21 打包的内部测试 deb 用真的 `dpkg -i` 装过两次（笔记本实机、一台 24.04 虚拟机），装完普通用户量自检可用，见同一文档 3.1.1：这验的是「真 dpkg 调 `postinst` 首次安装」这一环。**经真 dpkg 的升级、卸载、purge 这边没验**；实机上卸载后的内核名单也没查到 |
| 22.04、Debian 12 上确实什么都不做 | 11-20 在两个云镜像虚拟机里以 root 直接跑脚本文件实测（22.04 是 AppArmor 3.0.4，Debian 12 是 3.0.8，`sh` 都是 dash）：`deb-postinst.sh configure` 带、不带版本号各一次，`deb-postrm.sh remove`、`purge` 各一次，都是退出码 0、没有输出，`/etc/apparmor.d/` 的文件和内核已加载的配置前后没有变化；对照是把配置直接交给系统的解析器，它报 `Could not open 'abi/4.0'`。没装真的 deb，dpkg 自己调脚本这一环没验 |
| Debian 13 上确实什么都不做（AppArmor 4.1.0，有 `abi/4.0`，但没有限制建 user namespace 的开关） | 11-20 同样的做法在云镜像虚拟机里实测：两个脚本都是退出码 0、没有输出、什么都没变。这里系统的解析器认这份配置（直接解析退出码 0），不装靠的是第 3 个条件。配置真加载进 Debian 13 的内核后启动器能不能用，没验 |
| 缓存文件名和配置文件同名 | 没核到（缓存目录只有 root 能读） |
| `local/stabledge-sandbox` 里写的规则确实生效 | 没做 |
| 补救命令（重跑安装后脚本） | `dpkg-reconfigure` 本身没真跑过。它会调的那一步（`postinst configure`）在 24.04 虚拟机里手工按参数跑过（上一行①里「删掉链接再配置」，结果是重新加载）。包名和 `dpkg-reconfigure` 会跑哪几个脚本，是打包会话 11-20 读包和读源码得到的 |
| `.dpkg-bak` 按目录加载时被跳过 | 只读过上游名单，没实测。脚本正常结束时不会留下这个文件 |
| `.dpkg-old`（卸载时留下的用户改过的那份）按目录加载时被跳过 | 只读过上游名单（libapparmor `private.c` 的 `ignored_suffixes`，11-20 读的 v4.0.1 标签，里面有 `.dpkg-old`，属于不出提示直接跳过的一类），没实测；3.0.4 这次没重读 |
| `disable/` 下是悬空链接时系统怎么判；禁用状态下把文件名直接传给解析器会不会被它自己跳过 | 没核。脚本用 `-e` 判，悬空链接算没禁用 |
