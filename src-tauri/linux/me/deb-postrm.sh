#!/bin/sh
# deb postrm: remove the AppArmor profile of the StablEdge Me sandbox launcher, on real removal only;
# on purge, also the cache directory of the update helper.
# Design notes are in the source tree, next to this script (src-tauri/sandbox-launcher/apparmor/README.md).
#
# This lives in postrm and not in prerm: on an upgrade (in-app updates included) dpkg calls the old
# package's prerm and postrm with "upgrade". Nothing is touched then, the profile stays loaded for the
# whole upgrade, and the new package's postinst replaces it in place with "-r".
#
# remove: unload the profile from the kernel. A file that was not modified locally is deleted; a modified
#         one is renamed with the suffix .dpkg-old and kept (AppArmor skips that suffix when it loads the
#         directory, so it no longer takes effect, but the local changes survive), and one line is printed.
# purge:  delete everything this package put there: the profile, .dpkg-dist, .dpkg-old, .dpkg-bak,
#         .dpkg-new and the hash record. Also the cache directory of the update helper
#         (src-tauri/update-helper, ADMIN_CACHE_DIR): the helper creates it on its first run, owned by
#         root and closed to everybody else, and no package lists it. It stays on "remove" (like the
#         rest of what the package wrote) and on "upgrade" (the helper may be installing from it right
#         now). A symbolic link under that name is not what the helper makes; it is neither followed
#         nor deleted.
# Whatever is under /etc/apparmor.d/local/ and disable/ belongs to the admin and is never touched.
set -u
NAME=stabledge-me-sandbox
DST=/etc/apparmor.d/$NAME
STATE_DIR=/var/lib/stabledge-me
STATE=$STATE_DIR/apparmor-profile.sha256
CACHE_DIR=/var/cache/stabledge-me

sum_of() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }

case "${1:-}" in
    remove|purge)
        if [ -f "$DST" ]; then
            # Unload from the kernel first. This fails when the profile was never loaded, and also when a
            # locally modified file no longer parses; in the second case the profile stays in the kernel
            # until the next reboot, attached to a path where no program is left. Both are ignored.
            if command -v apparmor_parser >/dev/null 2>&1; then
                apparmor_parser -R "$DST" >/dev/null 2>&1 || true
            fi
            recorded=$(cat "$STATE" 2>/dev/null || true)
            if [ "$1" = purge ] || { [ -n "$recorded" ] && [ "$(sum_of "$DST")" = "$recorded" ]; }; then
                rm -f "$DST"
            elif mv -f "$DST" "$DST.dpkg-old"; then
                echo "stabledge-me: the AppArmor profile was unloaded; your modified copy is kept as $DST.dpkg-old (it is no longer loaded)."
            fi
        fi
        # At boot the system writes a cache entry per profile (the 24.04 loader passes --write-cache) and
        # "-R" does not remove it, so it is removed here. Nothing happens when there is no cache. On 24.04
        # the cache is under /var/cache/apparmor/<8 hex digits>.0/. That the cache entry is named like the
        # profile file has not been verified (the directory is readable by root only).
        rm -f /var/cache/apparmor/*/"$NAME" 2>/dev/null || true
        if [ "$1" = purge ]; then
            rm -f "$DST.dpkg-dist" "$DST.dpkg-old" "$DST.dpkg-bak" "$DST.dpkg-new" "$STATE"
            rmdir "$STATE_DIR" 2>/dev/null || true
            if [ -d "$CACHE_DIR" ] && [ ! -L "$CACHE_DIR" ]; then
                rm -rf "$CACHE_DIR" 2>/dev/null || true
            fi
        fi
        ;;
esac
exit 0
