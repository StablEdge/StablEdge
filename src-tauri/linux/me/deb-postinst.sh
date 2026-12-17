#!/bin/sh
# deb postinst: install the AppArmor profile of the StablEdge Me sandbox launcher on systems that need it,
# and keep a locally modified profile across upgrades.
# Design notes, verification status and packaging instructions are in the source tree, next to this
# script (src-tauri/sandbox-launcher/apparmor/README.md). After any change run sim-test.sh from there.
#
# The profile is not shipped under /etc. The package only carries
# /usr/share/stabledge-me/apparmor/stabledge-me-sandbox, and this script copies it to /etc/apparmor.d/ where
# it is needed. Reason: older AppArmor releases cannot parse its syntax, so the file must not show up in
# that directory on those systems. dpkg's own conffile handling therefore does not apply, and the same
# convention is implemented here by hand.
#
# The profile is installed only when all of the following hold. The checks look at the mechanism itself,
# never at the distribution name. If any of them fails, nothing is changed and nothing is printed.
#   1. /etc/apparmor.d/abi/4.0 exists: the system's AppArmor understands the profile syntax.
#   2. apparmor_parser is present and AppArmor is enabled.
#   3. /proc/sys/kernel/apparmor_restrict_unprivileged_userns is 1: the restriction is in effect.
# If these become true only after installation (the restriction is switched on later, or the system is
# upgraded to a release with AppArmor 4), this script has to be run again; see the README.
#
# What happens to /etc/apparmor.d/stabledge-me-sandbox ("recorded" is the hash stored in $STATE):
#   - missing:           install the packaged profile and record its hash. To turn the profile off, use
#                        a link under disable/; a deleted file comes back on the next upgrade.
#   - same as packaged:  leave it.
#   - same as recorded:  (not modified locally) replace it with the packaged profile and record the new
#                        hash. If the new profile then fails to load, the replaced one is put back.
#   - anything else:     (modified locally, or no record) keep it, save the packaged profile next to it
#                        with the suffix .dpkg-dist, and print one line.
# When AppArmor loads the whole directory it silently skips names ending in .dpkg-dist, .dpkg-new,
# .dpkg-bak and .dpkg-old (the last one is what deb-postrm.sh leaves behind). Where this comes from:
# the list ignored_suffixes in libapparmor's private.c, read at tag v4.0.1 for all four names; an
# earlier reading found the same list in 3.0.4. Seen in practice on 4.0.1 for .dpkg-dist and .dpkg-new
# only. A file name passed directly to apparmor_parser is NOT skipped, so only $DST is ever passed to
# it below.
#
# Compatibility rule: a new launcher must work under every profile version released so far. It relies on
# two things only: the attachment path /usr/bin/stabledge-me-sandbox, and permission to create user
# namespaces. A release that cannot keep this rule must make this script replace the profile
# unconditionally and say so on the spot, instead of keeping the local one.
#
# No failure here may fail the installation. During an in-app update this script runs while the old
# program is still running: "-r" replaces the loaded profile in place, it is never unloaded first.
set -u
NAME=stabledge-me-sandbox
SRC=/usr/share/stabledge-me/apparmor/$NAME
DST=/etc/apparmor.d/$NAME
DIST=$DST.dpkg-dist
BAK=$DST.dpkg-bak
DISABLED=/etc/apparmor.d/disable/$NAME
STATE_DIR=/var/lib/stabledge-me
STATE=$STATE_DIR/apparmor-profile.sha256
RESTRICT_KNOB=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
ENABLED_FLAG=/sys/module/apparmor/parameters/enabled

# Only "configure" is handled (first install, upgrade and reinstall all get here); abort-* and the rest
# change nothing.
[ "${1:-}" = configure ] || exit 0

[ -f "$SRC" ] || exit 0
[ -e /etc/apparmor.d/abi/4.0 ] || exit 0
command -v apparmor_parser >/dev/null 2>&1 || exit 0
[ "$(cat "$ENABLED_FLAG" 2>/dev/null)" = Y ] || exit 0
[ "$(cat "$RESTRICT_KNOB" 2>/dev/null)" = 1 ] || exit 0

sum_of() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }
warn() { echo "stabledge-me: $*" >&2; }
# Without the record the next upgrade treats the file as locally modified and keeps it: the safe side.
record_sum() {
    mkdir -p "$STATE_DIR" 2>/dev/null && { echo "$1" > "$STATE"; } 2>/dev/null && return 0
    warn "could not record the profile hash in $STATE; the next upgrade will keep $DST as it is."
}

new_sum=$(sum_of "$SRC")
[ -n "$new_sum" ] || { warn "could not read $SRC; sandboxed scripts and plugins may be refused."; exit 0; }
recorded=$(cat "$STATE" 2>/dev/null || true)

# A leftover from an interrupted earlier run is never trusted.
rm -f "$BAK"

# Put the packaged profile at $DST. It is written under a temporary name and then renamed, so a failure
# cannot leave half a file; the temporary name ends in .dpkg-new, which AppArmor skips if it is left over.
# Once the file is in place a failure to record its hash is only a warning: the profile still gets loaded.
install_ours() {
    if cp -f "$SRC" "$DST.dpkg-new" && chmod 644 "$DST.dpkg-new" && mv -f "$DST.dpkg-new" "$DST"; then
        record_sum "$new_sum"
        rm -f "$DIST"
        return 0
    fi
    rm -f "$DST.dpkg-new"
    return 1
}

ours=no      # Is $DST the packaged profile now? Decides what happens when loading fails.
have_prev=no # Is the profile that was just replaced saved as $BAK?
if [ ! -e "$DST" ]; then
    install_ours || { warn "could not install $DST; sandboxed scripts and plugins may be refused."; exit 0; }
    ours=yes
else
    cur_sum=$(sum_of "$DST")
    if [ "$cur_sum" = "$new_sum" ]; then
        # Already the packaged profile (reinstall, or the admin adopted the .dpkg-dist file). Make sure
        # the record exists and drop the .dpkg-dist file that is no longer needed.
        record_sum "$new_sum"
        rm -f "$DIST"
        ours=yes
    elif [ -n "$recorded" ] && [ "$cur_sum" = "$recorded" ]; then
        # Keep the profile that works today until the new one has been loaded.
        cp -pf "$DST" "$BAK" && have_prev=yes
        install_ours || { rm -f "$BAK"; warn "could not update $DST; the previous profile stays in place."; exit 0; }
        ours=yes
    else
        # Say which of the two it is: with no record nobody can tell whether the file was edited, and
        # "modified locally" would be a claim this script cannot back.
        if [ -n "$recorded" ]; then
            why="was modified locally and is kept"
        else
            why="has no install record, so the existing file is kept"
        fi
        if cp -f "$SRC" "$DIST" && chmod 644 "$DIST"; then
            echo "stabledge-me: $DST $why; the packaged version is saved as $DIST."
        else
            warn "$DST $why; could not save the packaged version as $DIST."
        fi
    fi
fi

# The admin has disabled this profile: the file follows the rules above but is not loaded. An upgrade
# does not switch back on what somebody switched off.
if [ -e "$DISABLED" ]; then
    rm -f "$BAK"
    exit 0
fi

if apparmor_parser -r "$DST"; then
    rm -f "$BAK"
    # A change to the system's security configuration is announced on the spot. Messages are in English
    # because the terminal running the installation is not necessarily UTF-8.
    echo "stabledge-me: AppArmor profile $DST is loaded for /usr/bin/stabledge-me-sandbox; it is removed when this package is removed."
elif [ "$have_prev" = yes ] && mv -f "$BAK" "$DST"; then
    # The new packaged profile does not load on this machine; the one it replaced did. Put that one back
    # (the compatibility rule above guarantees the new launcher works with it) and record its hash again,
    # so that the next upgrade tries the replacement again.
    record_sum "$recorded"
    if apparmor_parser -r "$DST"; then
        warn "the new AppArmor profile for the sandbox could not be loaded; the previous version was restored and is loaded."
    else
        warn "the new AppArmor profile for the sandbox could not be loaded, and the restored previous version could not be loaded either; sandboxed scripts and plugins are refused until this is fixed."
    fi
elif [ "$ours" = yes ]; then
    # The packaged profile cannot be loaded here and there is nothing to go back to. The file is not left
    # behind: at boot AppArmor 4.0 loads the directory as a whole and one bad file makes that report failure.
    rm -f "$DST" "$STATE" "$BAK"
    warn "could not load the AppArmor profile for the sandbox; sandboxed scripts and plugins are refused until this is fixed."
else
    # What cannot be loaded is the locally modified profile: it is the admin's file and stays.
    warn "the locally modified $DST could not be loaded; sandboxed scripts and plugins are refused until it is fixed (packaged version: $DIST)."
fi
exit 0
