#!/usr/bin/env bash
# Read-only collector for the disk management acceptance on the NAS host
# (docs/platform/research/acceptance-nas-disk-management.md).
#
# Install as root:  install -m 0755 -o root -g root disk-management-collect.sh /usr/local/sbin/notlost-acceptance-collect
# and limit the acceptance key to it in root's authorized_keys:
#   command="/usr/local/sbin/notlost-acceptance-collect",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA… the-office
#
# ssh passes the client's command line in SSH_ORIGINAL_COMMAND; run by hand, the arguments are used.
# Each sub-command only reads. Arguments are checked against strict patterns and never reach a shell,
# so the key can't run anything but these reads.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C

usage() {
  cat <<'EOF'
Usage: notlost-acceptance-collect <sub-command> [argument]

  host                 NotLost, ZFS, kernel, systemd and OS versions
  disks                lsblk of every disk, with transport, model, serial and sector sizes
  layout <disk>        lsblk --json as the helper reads it, wipefs --no-act --json, sgdisk --print
                       and the sector sizes of one sd disk, such as sdc
  wipefs <device>      wipefs --no-act --json of one sd disk or partition, such as sdc1
  zdb <device>         zdb -l of one sd disk or partition
  pools                zpool list, zpool status -P -L -p and -g -p of every imported pool
  importable           zpool import (lists only, imports nothing)
  datasets             zfs list of every dataset and zvol, and /dev/zvol
  props <name>         zfs get of one dataset or zvol, as the helper reads it, and all its properties
  security             systemd-analyze security of the NotLost units
  journal <since>      the helper's and the web unit's journal since a time, such as 2026-12-08T10:00
  status               notlost status
  doctor               notlost doctor
  test-pools           any notlost-test pool left by the real suites
EOF
}

die() {
  echo "notlost-acceptance-collect: $*" >&2
  exit 2
}

# Prints a section header, then runs the command; a failing command is reported, not fatal.
section() {
  echo "### $*"
  local status=0
  "$@" 2>&1 || status=$?
  echo "### exit $status"
  echo
}

disk_device() {
  [[ "$1" =~ ^sd[a-z]{1,3}$ ]] || die "not an sd disk: $1"
}

block_device() {
  [[ "$1" =~ ^sd[a-z]{1,3}[0-9]{0,3}$ ]] || die "not an sd disk or partition: $1"
}

zfs_name() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,254}$ && "$1" != *..* ]] || die "not a dataset name: $1"
}

journal_time() {
  [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$ ]] || die "not a time: $1"
}

sector_sizes() {
  local disk="$1"
  echo "logical_block_size $(cat "/sys/block/$disk/queue/logical_block_size")"
  echo "physical_block_size $(cat "/sys/block/$disk/queue/physical_block_size")"
}

# Matches the argv the host adapters run (packages/host/src/real), so outputs can become fixtures.
ZPOOL_LIST_COLUMNS=name,guid,size,allocated,free,health,readonly
DATASET_COLUMNS=name,type,mounted,mountpoint,canmount,encryption,used,available,compression,quota,readonly,volsize,refreservation
LSBLK_COLUMNS=NAME,PARTUUID,PARTTYPE,SIZE,FSTYPE,LABEL,PTTYPE
GET_PROPERTIES=type,compression,readonly,quota,reservation,mountpoint,atime

run() {
  local command="$1"
  shift
  case "$command:$#" in
    host:0)
      section cat /opt/notlost/current/installer/VERSION
      section zfs version
      section uname -srm
      section systemctl --version
      section cat /etc/os-release
      ;;
    disks:0)
      section lsblk --json --bytes -o NAME,PATH,TYPE,SIZE,TRAN,VENDOR,MODEL,SERIAL,LOG-SEC,PHY-SEC,RM,HOTPLUG,FSTYPE,LABEL,PARTN,PTTYPE,MOUNTPOINTS
      section lsusb -t
      ;;
    layout:1)
      disk_device "$1"
      section lsblk --json --bytes -o "$LSBLK_COLUMNS" "/dev/$1"
      section wipefs --no-act --json "/dev/$1"
      section sgdisk --print "/dev/$1"
      section sector_sizes "$1"
      ;;
    wipefs:1)
      block_device "$1"
      section wipefs --no-act --json "/dev/$1"
      ;;
    zdb:1)
      block_device "$1"
      section zdb -l "/dev/$1"
      ;;
    pools:0)
      section zpool list -Hp -o "$ZPOOL_LIST_COLUMNS"
      section zpool status -P -L -p
      section zpool status -g -p
      ;;
    importable:0)
      section zpool import
      ;;
    datasets:0)
      section zfs list -Hp -t filesystem,volume -o "$DATASET_COLUMNS"
      section ls -lR /dev/zvol
      ;;
    props:1)
      zfs_name "$1"
      section zfs get -Hp -o name,property,value,source "$GET_PROPERTIES" "$1"
      section zfs get -Hp all "$1"
      ;;
    security:0)
      section systemd-analyze security --no-pager notlost-helper.service
      section systemd-analyze security --no-pager notlost.service
      section systemd-analyze security --no-pager notlost-backup.service
      ;;
    journal:1)
      journal_time "$1"
      section journalctl --no-pager -o short-iso -u notlost-helper.service -u notlost.service --since "${1/T/ }"
      ;;
    status:0)
      section notlost status
      ;;
    doctor:0)
      section notlost doctor
      ;;
    test-pools:0)
      section zpool list -H -o name
      ;;
    help:0)
      usage
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
}

if [[ -n "${SSH_ORIGINAL_COMMAND:-}" ]]; then
  [[ "$SSH_ORIGINAL_COMMAND" =~ ^[A-Za-z0-9_.:/\ -]+$ ]] || die "the command holds characters it doesn't take"
  read -r -a words <<<"$SSH_ORIGINAL_COMMAND"
  run "${words[@]}"
elif (($# > 0)); then
  run "$@"
else
  usage >&2
  exit 2
fi
