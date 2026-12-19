#!/bin/sh
# rpm %postun: after a real removal, delete the empty directories the package leaves under its
# install directory, the directory the update helper was installed in, and the cache directory of
# the update helper.
#
# Why the directories: the rpm lists every file but only one directory, the install directory itself. rpm deletes
# what the package lists, so the files go and the whole tree of sub-directories stays behind, empty
# (seen on Fedora 44 on 2026-11-21: 2083 directories after "dnf remove"). The deb does not have this
# problem: dpkg removes directories that became empty on its own.
#
# $1 is the number of copies of this package that remain installed once the transaction is over:
# 0 on removal, 1 or more on an upgrade or a reinstall. Nothing is done unless it is exactly 0; when
# the argument is missing nothing is done either.
#
# Only rmdir is used, so nothing that still has a file in it can be deleted: a file that did not come
# from the package (one an admin put there, a byte-code cache written when the bundled Python was run
# as root) stays, together with the directories above it. Symbolic links are not followed.
#
# No "find": a scriptlet cannot rely on anything the package does not depend on, and findutils is
# not in the dependency list. Only the shell, rmdir and rm (coreutils) are needed.
#
# The cache directory: the update helper (src-tauri/update-helper, ADMIN_CACHE_DIR) creates it on its
# first run, owned by root and closed to everybody else, and keeps the package it is installing in it.
# No package lists it, so nothing else would ever delete it. rpm has no "purge": a removal is the only
# moment to do it. On an upgrade ($1 is 1 or more) it is left alone: the helper may be installing from
# it right now. A symbolic link under that name is not what the helper makes; it is neither followed
# nor deleted.
#
# The helper's directory: a package built with in-app updates installs the update helper as the only
# file of this directory (scripts/linux/package-constants.mjs, UPDATE_HELPER_DIR). Same story as the
# install directory: the rpm lists the file, not the directory, so the directory would stay behind,
# empty. rmdir only, and only this one level: anything somebody else put there keeps it in place. A
# package built without in-app updates never creates it; then there is nothing to do.
#
# The documentation directory: a package that ships documents (the Me package ships the third-party
# notices; scripts/linux/linux-product-table.mjs, docFiles) lists them as files, not the directory
# they are in, so the directory would stay behind, empty (seen on Fedora 44 on 2026-12-15). Same as
# the helper's directory: rmdir only, only this one level. A package without documents never has it.
set -u
ROOT=/usr/lib/stabledge-me
CACHE=/var/cache/stabledge-me
HELPER_DIR=/usr/libexec/stabledge-me
DOC_DIR=/usr/share/doc/stabledge-me

[ "${1:-}" = 0 ] || exit 0

if [ -d "$CACHE" ] && [ ! -L "$CACHE" ]; then
    rm -rf "$CACHE" 2>/dev/null || true
fi

if [ -d "$HELPER_DIR" ] && [ ! -L "$HELPER_DIR" ]; then
    rmdir "$HELPER_DIR" 2>/dev/null || true
fi

if [ -d "$DOC_DIR" ] && [ ! -L "$DOC_DIR" ]; then
    rmdir "$DOC_DIR" 2>/dev/null || true
fi

[ -d "$ROOT" ] && [ ! -L "$ROOT" ] || exit 0

# Depth first. The word list of "for" is expanded once, before the first pass, so the recursive call
# may reuse the variable. The three patterns together match every name, hidden ones included, and
# never "." or ".."; a pattern that matches nothing is left as it is and fails the -d test.
prune() {
    for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
        if [ -d "$entry" ] && [ ! -L "$entry" ]; then
            prune "$entry"
        fi
    done
    rmdir "$1" 2>/dev/null || true
}

prune "$ROOT"
exit 0
