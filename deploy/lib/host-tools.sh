#!/bin/bash
# The host tools NotLost uses (docs/platform/decisions/0006-layout-backups-and-host-tools.md): each
# check prints one line, `ok|missing|old <tool> <detail>`, and succeeds only for `ok`. The installer
# warns on what it prints and installs `rsync`, `cifs-utils`, `hdparm`, `smartmontools` and `gdisk`; it never installs or upgrades ZFS.
# `notlost setup` and `notlost doctor` source this file too.
#
# Sourced, never run: it sets no shell options of its own.

readonly ZFS_MINIMUM_VERSION=2.1

# Whether dotted version $1 is at least $2 (numerically, part by part).
version_at_least() {
  local -a have want
  IFS=. read -r -a have <<<"$1"
  IFS=. read -r -a want <<<"$2"
  local index
  for index in 0 1 2; do
    local a="${have[index]:-0}" b="${want[index]:-0}"
    [[ "$a" =~ ^[0-9]+$ && "$b" =~ ^[0-9]+$ ]] || return 1
    ((10#$a > 10#$b)) && return 0
    ((10#$a < 10#$b)) && return 1
  done
  return 0
}

# OpenZFS 2.1 or later (snapshots 0004), from the first line of `zfs version`, such as "zfs-2.2.2-0ubuntu9".
check_zfs() {
  local first_line version
  if ! command -v zfs >/dev/null; then
    printf 'missing zfs not installed (OpenZFS %s or later is needed to use pools)\n' "$ZFS_MINIMUM_VERSION"
    return 1
  fi
  first_line=$(zfs version 2>/dev/null | head -n 1 || true)
  if [[ ! "$first_line" =~ ^zfs-([0-9]+\.[0-9]+(\.[0-9]+)?) ]]; then
    printf 'missing zfs cannot tell its version from "%s"\n' "$first_line"
    return 1
  fi
  version="${BASH_REMATCH[1]}"
  if ! version_at_least "$version" "$ZFS_MINIMUM_VERSION"; then
    printf 'old zfs %s (OpenZFS %s or later is needed)\n' "$version" "$ZFS_MINIMUM_VERSION"
    return 1
  fi
  printf 'ok zfs %s\n' "$version"
}

check_rsync() {
  local first_line
  if ! command -v rsync >/dev/null; then
    printf 'missing rsync not installed\n'
    return 1
  fi
  # "rsync  version 3.2.7  protocol version 31"
  first_line=$(rsync --version 2>/dev/null | head -n 1 || true)
  printf 'ok rsync %s\n' "${first_line:-version unknown}"
}

check_mount_cifs() {
  if ! command -v mount.cifs >/dev/null; then
    printf 'missing mount.cifs not installed (the cifs-utils package)\n'
    return 1
  fi
  printf 'ok mount.cifs %s\n' "$(command -v mount.cifs)"
}

check_hdparm() {
  if ! command -v hdparm >/dev/null; then
    printf 'missing hdparm not installed (spins a disk down before it sleeps)\n'
    return 1
  fi
  printf 'ok hdparm %s\n' "$(command -v hdparm)"
}

check_smartctl() {
  if ! command -v smartctl >/dev/null; then
    printf 'missing smartctl not installed (the smartmontools package; reads disk health)\n'
    return 1
  fi
  printf 'ok smartctl %s\n' "$(command -v smartctl)"
}

check_sgdisk() {
  if ! command -v sgdisk >/dev/null; then
    printf 'missing sgdisk not installed (the gdisk package; partitions a disk to prepare it)\n'
    return 1
  fi
  printf 'ok sgdisk %s\n' "$(command -v sgdisk)"
}

check_wipefs() {
  if ! command -v wipefs >/dev/null; then
    printf 'missing wipefs not installed (the util-linux package; finds and clears old signatures)\n'
    return 1
  fi
  printf 'ok wipefs %s\n' "$(command -v wipefs)"
}

check_lsblk() {
  if ! command -v lsblk >/dev/null; then
    printf 'missing lsblk not installed (the util-linux package; lists disks and partitions)\n'
    return 1
  fi
  printf 'ok lsblk %s\n' "$(command -v lsblk)"
}

check_udevadm() {
  if ! command -v udevadm >/dev/null; then
    printf 'missing udevadm not installed (the udev package; waits for new partitions to appear)\n'
    return 1
  fi
  printf 'ok udevadm %s\n' "$(command -v udevadm)"
}

# Prints every check's line; fails when any check does.
check_host_tools() {
  local status=0
  check_zfs || status=1
  check_rsync || status=1
  check_mount_cifs || status=1
  check_hdparm || status=1
  check_smartctl || status=1
  check_sgdisk || status=1
  check_wipefs || status=1
  check_lsblk || status=1
  check_udevadm || status=1
  return "$status"
}
