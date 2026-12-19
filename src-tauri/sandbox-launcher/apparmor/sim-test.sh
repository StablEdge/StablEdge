#!/bin/bash
# deb-postinst.sh、deb-postrm.sh 的模拟测试。不用 root，不碰临时目录以外的任何东西：
# 把脚本里的绝对路径全部改写到一个假的根目录下，apparmor_parser 换成替身（记录参数；退出码读
# parser.rc；parser.bad 里有内容时，被加载的文件只要含这段文字就失败，用来模拟「只有新版加载不了」），
# 然后逐个场景执行并核对结果。它只验升级逻辑，不验真实的 AppArmor 行为（那要装包实测）。
# 用法：bash sim-test.sh    全部通过退出码 0，否则 1。
HERE="$(cd "$(dirname "$0")" && pwd)"
for s in deb-postinst.sh deb-postrm.sh; do sh -n "$HERE/$s" || { echo "sh -n $s 失败"; exit 1; }; done

T="$(mktemp -d)" || exit 9
PASS=0
FAIL=0
ok() { if eval "$2"; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "  FAIL [$CASE] $1"; fi; }

# 建一个三项前提都满足的假根目录。$1 是场景名。
setup() {
  CASE="$1"
  ROOT="$T/$1"
  A="$ROOT/etc/apparmor.d"
  mkdir -p "$A/abi" "$A/disable" "$A/local" "$ROOT/usr/share/stabledge/apparmor" "$ROOT/proc" "$ROOT/sys" "$ROOT/bin" "$ROOT/var/cache/apparmor/abc.0"
  : > "$A/abi/4.0"
  echo 1 > "$ROOT/proc/knob"
  echo Y > "$ROOT/sys/enabled"
  echo 0 > "$ROOT/parser.rc"
  : > "$ROOT/parser.log"
  : > "$ROOT/parser.bad"
  echo "packaged v1" > "$ROOT/usr/share/stabledge/apparmor/stabledge-sandbox"
  cat > "$ROOT/bin/apparmor_parser" <<EOF
#!/bin/sh
echo "\$*" >> "$ROOT/parser.log"
for a in "\$@"; do f="\$a"; done
if [ -s "$ROOT/parser.bad" ] && grep -qF "\$(cat "$ROOT/parser.bad")" "\$f" 2>/dev/null; then exit 1; fi
exit "\$(cat "$ROOT/parser.rc")"
EOF
  chmod +x "$ROOT/bin/apparmor_parser"
  for s in postinst postrm; do
    sed -e "s#/etc/apparmor.d#$A#g" -e "s#/usr/share/stabledge#$ROOT/usr/share/stabledge#g" \
      -e "s#/var/lib/stabledge#$ROOT/var/lib/stabledge#g" -e "s#/var/cache/apparmor#$ROOT/var/cache/apparmor#g" \
      -e "s#/var/cache/stabledge#$ROOT/var/cache/stabledge#g" \
      -e "s#/proc/sys/kernel/apparmor_restrict_unprivileged_userns#$ROOT/proc/knob#g" \
      -e "s#/sys/module/apparmor/parameters/enabled#$ROOT/sys/enabled#g" "$HERE/deb-$s.sh" > "$ROOT/$s"
  done
  DST="$A/stabledge-sandbox"
  STATE="$ROOT/var/lib/stabledge/apparmor-profile.sha256"
  SRC="$ROOT/usr/share/stabledge/apparmor/stabledge-sandbox"
  CACHE="$ROOT/var/cache/stabledge"
}
# 更新安装小程序留下的样子：缓存目录下一个 update 目录，里面是装过的那个包。
mkcache() { mkdir -p "$CACHE/update" && echo package > "$CACHE/update/stabledge.deb" && chmod 700 "$CACHE"; }
run() { OUT="$(PATH="$ROOT/bin:$PATH" sh "$ROOT/$1" "${@:2}" 2>&1)"; RC=$?; }
sum() { sha256sum "$1" | cut -d' ' -f1; }
calls() { wc -l < "$ROOT/parser.log"; }

# ---- postinst：首次安装、重装 ----
setup fresh; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "装上了" 'cmp -s "$SRC" "$DST"'
ok "权限 644" '[ "$(stat -c %a "$DST")" = 644 ]'
ok "记了哈希" '[ "$(cat "$STATE")" = "$(sum "$SRC")" ]'
ok "只对目标文件调了一次 -r" '[ "$(cat "$ROOT/parser.log")" = "-r $DST" ]'
ok "打印了已加载" 'echo "$OUT" | grep -q "is loaded"'
ok "没留临时文件" '[ ! -e "$DST.dpkg-new" ]'

setup reinstall; run postinst configure; : > "$ROOT/parser.log"; run postinst configure
ok "内容不变" 'cmp -s "$SRC" "$DST"'
ok "没有 .dpkg-dist" '[ ! -e "$DST.dpkg-dist" ]'
ok "重载一次" '[ "$(calls)" = 1 ]'

# ---- postinst：升级 ----
setup upgrade_unmodified; run postinst configure; echo "packaged v2" > "$SRC"; : > "$ROOT/parser.log"; run postinst configure
ok "换成新版" 'cmp -s "$SRC" "$DST"'
ok "哈希是新版的" '[ "$(cat "$STATE")" = "$(sum "$SRC")" ]'
ok "没有 .dpkg-dist" '[ ! -e "$DST.dpkg-dist" ]'
ok "对目标文件调 -r" '[ "$(cat "$ROOT/parser.log")" = "-r $DST" ]'
ok "没留备份" '[ ! -e "$DST.dpkg-bak" ]'

# 用户直接删了配置文件（没用 disable/）：升级时装回来。
setup upgrade_after_delete; run postinst configure; rm "$DST"; echo "packaged v2" > "$SRC"; : > "$ROOT/parser.log"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "装回来了，是新版" 'cmp -s "$SRC" "$DST"'
ok "哈希是新版的" '[ "$(cat "$STATE")" = "$(sum "$SRC")" ]'
ok "重新加载" '[ "$(cat "$ROOT/parser.log")" = "-r $DST" ]'
ok "打印了已加载" 'echo "$OUT" | grep -q "is loaded"'
setup reinstall_after_delete; run postinst configure; rm "$DST"; : > "$ROOT/parser.log"; run postinst configure
ok "同版本重装也装回" 'cmp -s "$SRC" "$DST"'
ok "重新加载" '[ "$(calls)" = 1 ]'

setup upgrade_modified; run postinst configure; echo "user edit" >> "$DST"; OLDSTATE="$(cat "$STATE")"
echo "packaged v2" > "$SRC"; : > "$ROOT/parser.log"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "保留用户的" 'grep -q "user edit" "$DST"'
ok ".dpkg-dist 是新版" 'cmp -s "$SRC" "$DST.dpkg-dist"'
ok "哈希记录没动" '[ "$(cat "$STATE")" = "$OLDSTATE" ]'
ok "打印了保留" 'echo "$OUT" | grep -q "modified locally and is kept"'
ok "只把目标文件传给解析器，不传 .dpkg-dist" '[ "$(cat "$ROOT/parser.log")" = "-r $DST" ]'
echo "packaged v3" > "$SRC"; run postinst configure
ok "再升一次仍保留" 'grep -q "user edit" "$DST"'
ok ".dpkg-dist 跟到 v3" 'cmp -s "$SRC" "$DST.dpkg-dist"'
cp "$DST.dpkg-dist" "$DST"; run postinst configure
ok "用户采用新版后 .dpkg-dist 清掉" '[ ! -e "$DST.dpkg-dist" ]'
ok "用户采用新版后哈希补上" '[ "$(cat "$STATE")" = "$(sum "$SRC")" ]'

setup modified_no_record; echo "hand written" > "$DST"; run postinst configure
ok "没有记录时按改过处理，保留" 'grep -q "hand written" "$DST"'
ok "写了 .dpkg-dist" 'cmp -s "$SRC" "$DST.dpkg-dist"'
ok "不凭空记哈希" '[ ! -e "$STATE" ]'
ok "提示说的是没有安装记录" 'echo "$OUT" | grep -q "has no install record, so the existing file is kept"'
ok "提示不说成改过" '! echo "$OUT" | grep -q "modified locally"'

# ---- postinst：禁用、加载失败 ----
setup disabled; ln -s "$DST" "$A/disable/stabledge-sandbox"; run postinst configure
ok "文件照常装" 'cmp -s "$SRC" "$DST"'
ok "不调解析器" '[ "$(calls)" = 0 ]'
ok "不打印" '[ -z "$OUT" ]'

setup load_fails_ours; echo 1 > "$ROOT/parser.rc"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "删掉刚装的文件" '[ ! -e "$DST" ]'
ok "删掉哈希" '[ ! -e "$STATE" ]'
ok "说明功能会被拒绝" 'echo "$OUT" | grep -q "are refused"'

setup load_fails_users; run postinst configure; echo "user edit" >> "$DST"; echo "packaged v2" > "$SRC"
echo 1 > "$ROOT/parser.rc"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "不删用户的文件" 'grep -q "user edit" "$DST"'
ok "说明是用户那份加载不了" 'echo "$OUT" | grep -q "locally modified"'

# 没改过 → 换成新版 → 新版加载不了：放回原来那份并重新记哈希，不能把好用的配置弄没。
setup upgrade_new_fails; run postinst configure; OLDSUM="$(sum "$DST")"
echo "packaged v2" > "$SRC"; echo "packaged v2" > "$ROOT/parser.bad"; : > "$ROOT/parser.log"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "放回了旧的" '[ "$(cat "$DST")" = "packaged v1" ]'
ok "哈希记回旧的" '[ "$(cat "$STATE")" = "$OLDSUM" ]'
ok "先加载新版、再加载旧版，都只传目标文件" '[ "$(cat "$ROOT/parser.log")" = "-r $DST
-r $DST" ]'
ok "说明放回了旧版" 'echo "$OUT" | grep -q "previous version was restored and is loaded"'
ok "没留备份和临时文件" '[ ! -e "$DST.dpkg-bak" ] && [ ! -e "$DST.dpkg-new" ] && [ ! -e "$DST.dpkg-dist" ]'
: > "$ROOT/parser.bad"; : > "$ROOT/parser.log"; run postinst configure
ok "新版能加载之后，下次升级照常换上" 'cmp -s "$SRC" "$DST" && [ "$(cat "$STATE")" = "$(sum "$SRC")" ]'
ok "没留备份" '[ ! -e "$DST.dpkg-bak" ]'

# 同上，但放回去的旧版也加载不了（解析器整个坏了）：旧文件留着，如实说明。
setup upgrade_all_fail; run postinst configure; OLDSUM="$(sum "$DST")"
echo "packaged v2" > "$SRC"; echo 1 > "$ROOT/parser.rc"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "旧文件留着" '[ "$(cat "$DST")" = "packaged v1" ]'
ok "哈希记回旧的" '[ "$(cat "$STATE")" = "$OLDSUM" ]'
ok "说明功能会被拒绝" 'echo "$OUT" | grep -q "are refused"'
ok "没留备份" '[ ! -e "$DST.dpkg-bak" ]'

# 禁用状态下升级：文件换成新版，不加载，不留备份。
setup upgrade_disabled; run postinst configure; ln -s "$DST" "$A/disable/stabledge-sandbox"
echo "packaged v2" > "$SRC"; : > "$ROOT/parser.log"; run postinst configure
ok "文件换成新版" 'cmp -s "$SRC" "$DST"'
ok "不调解析器" '[ "$(calls)" = 0 ]'
ok "没留备份" '[ ! -e "$DST.dpkg-bak" ]'

# 文件已经放好、只是哈希记不下来（状态目录建不了）：仍然加载，只警告。
setup record_fails; mkdir -p "$ROOT/var/lib"; : > "$ROOT/var/lib/stabledge"; run postinst configure
ok "退出码 0" '[ $RC = 0 ]'
ok "文件装上了" 'cmp -s "$SRC" "$DST"'
ok "仍然加载" '[ "$(cat "$ROOT/parser.log")" = "-r $DST" ]'
ok "警告哈希没记上" 'echo "$OUT" | grep -q "could not record the profile hash"'
ok "打印了已加载" 'echo "$OUT" | grep -q "is loaded"'
echo "packaged v2" > "$SRC"; run postinst configure
ok "没有记录时下次升级保留现有的" '[ "$(cat "$DST")" = "packaged v1" ] && cmp -s "$SRC" "$DST.dpkg-dist"'

# ---- postinst：前提不满足时什么都不做 ----
setup gate_no_abi; rm "$A/abi/4.0"; run postinst configure
ok "不装" '[ ! -e "$DST" ]'
ok "不调解析器" '[ "$(calls)" = 0 ]'
ok "不打印" '[ -z "$OUT" ]'
setup gate_knob_0; echo 0 > "$ROOT/proc/knob"; run postinst configure
ok "不装" '[ ! -e "$DST" ]'
ok "不打印" '[ -z "$OUT" ]'
setup gate_knob_missing; rm "$ROOT/proc/knob"; run postinst configure
ok "不装" '[ ! -e "$DST" ]'
setup gate_aa_off; echo N > "$ROOT/sys/enabled"; run postinst configure
ok "不装" '[ ! -e "$DST" ]'
setup gate_no_parser; rm "$ROOT/bin/apparmor_parser"
OUT="$(PATH="$ROOT/bin:/nonexistent" /bin/sh "$ROOT/postinst" configure 2>&1)"; RC=$?
ok "退出码 0" '[ $RC = 0 ]'
ok "不装" '[ ! -e "$DST" ]'
setup not_configure; run postinst abort-upgrade 1.0
ok "不装" '[ ! -e "$DST" ]'
ok "不调解析器" '[ "$(calls)" = 0 ]'

# ---- postrm ----
setup rm_upgrade; run postinst configure; : > "$ROOT/parser.log"; run postrm upgrade 2.0
ok "升级时文件还在" '[ -e "$DST" ]'
ok "升级时哈希还在" '[ -e "$STATE" ]'
ok "升级时不调解析器" '[ "$(calls)" = 0 ]'

setup rm_remove_clean; run postinst configure; : > "$ROOT/parser.log"
: > "$ROOT/var/cache/apparmor/abc.0/stabledge-sandbox"; : > "$A/local/stabledge-sandbox"; run postrm remove
ok "退出码 0" '[ $RC = 0 ]'
ok "从内核卸掉" '[ "$(cat "$ROOT/parser.log")" = "-R $DST" ]'
ok "文件删了" '[ ! -e "$DST" ]'
ok "缓存删了" '[ ! -e "$ROOT/var/cache/apparmor/abc.0/stabledge-sandbox" ]'
ok "local/ 下用户的文件没动" '[ -e "$A/local/stabledge-sandbox" ]'

setup rm_remove_modified; run postinst configure; echo "user edit" >> "$DST"; : > "$ROOT/parser.log"; run postrm remove
ok "从内核卸掉" '[ "$(cat "$ROOT/parser.log")" = "-R $DST" ]'
ok "改过的改名留着" '[ ! -e "$DST" ] && grep -q "user edit" "$DST.dpkg-old"'
ok "打印了留在哪" 'echo "$OUT" | grep -q "dpkg-old"'
run postrm purge
ok "purge 后留的那份也删了" '[ ! -e "$DST.dpkg-old" ]'
ok "purge 后哈希删了" '[ ! -e "$STATE" ]'
ok "purge 后状态目录删了" '[ ! -d "$ROOT/var/lib/stabledge" ]'

setup rm_purge_direct; run postinst configure; echo "user edit" >> "$DST"; echo "packaged v2" > "$SRC"; run postinst configure
: > "$A/local/stabledge-sandbox"; run postrm purge
ok "我们放的全删" '[ ! -e "$DST" ] && [ ! -e "$DST.dpkg-dist" ] && [ ! -e "$STATE" ]'
ok "没有任何带后缀的残留" '[ -z "$(ls "$A" | grep "^stabledge-sandbox\.")" ]'
ok "local/ 下用户的文件没动" '[ -e "$A/local/stabledge-sandbox" ]'

setup rm_never_installed; rm "$A/abi/4.0"; run postinst configure; run postrm remove
ok "退出码 0" '[ $RC = 0 ]'
ok "不调解析器" '[ "$(calls)" = 0 ]'

# ---- postrm：更新安装小程序的缓存目录，只在 purge 时删 ----
setup rm_cache; ok "脚本里的缓存目录改写到了假根目录下" 'grep -q "^CACHE_DIR=$CACHE\$" "$ROOT/postrm"'
run postinst configure; mkcache; run postrm upgrade 2.0
ok "升级时缓存目录还在" '[ -s "$CACHE/update/stabledge.deb" ]'
run postrm remove
ok "remove 时缓存目录还在" '[ -s "$CACHE/update/stabledge.deb" ]'
run postrm purge
ok "退出码 0" '[ $RC = 0 ]'
ok "没有输出" '[ -z "$OUT" ]'
ok "purge 后缓存目录整个删了" '[ ! -e "$CACHE" ]'
ok "/var/cache 下别的没动" '[ -d "$ROOT/var/cache/apparmor/abc.0" ]'

setup rm_cache_link; run postinst configure; mkdir -p "$ROOT/elsewhere"; echo keep > "$ROOT/elsewhere/f"
ln -s "$ROOT/elsewhere" "$CACHE"; run postrm purge
ok "退出码 0" '[ $RC = 0 ]'
ok "缓存目录的位置上是符号链接：链接不删" '[ -L "$CACHE" ]'
ok "链接指向的东西不动" '[ "$(cat "$ROOT/elsewhere/f")" = keep ]'

setup rm_cache_absent; run postrm purge
ok "没有缓存目录、也从没装过配置：退出码 0、没有输出" '[ $RC = 0 ] && [ -z "$OUT" ]'

echo "PASS=$PASS FAIL=$FAIL"
rm -rf "$T"
[ "$FAIL" = 0 ]
