#!/bin/bash
# NotLost's installer (docs/platform/install.md; the layout is docs/platform/deployment-spec.md's).
# Run it as root from the unpacked, verified release tarball:
#
#   sudo ./install.sh [--listen ADDRESS] [--yes]
#   sudo ./install.sh --rollback [--yes]
#   sudo /opt/notlost/<version>/installer/install.sh --activate     (a rollback runs this)
#   sudo ./install.sh --uninstall [--purge]                         (`notlost uninstall` runs this)
#
# A first run installs; a run from a newer tarball upgrades (the new release next to the old one,
# `current` switched, the services restarted, and a rollback if they do not start). Config, the
# master key and data are never overwritten. Each release keeps a copy of this script in
# /opt/notlost/<version>/installer/, which a rollback runs to put that release's system files back.
# DESTDIR=<dir> lays the files out under <dir> instead, without packages, users, ownership or
# systemd: the tests in deploy/install/ use it, and set DESTDIR_SYSTEMD=1 to run the start check and
# the rollback against stubbed systemctl and curl.
set -euo pipefail
# Without it, a failing command inside $(...) would go unnoticed.
shopt -s inherit_errexit nullglob

# A DESTDIR run keeps its caller's PATH, which is where the tests put their stubs.
[[ -n "${DESTDIR:-}" ]] || PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 022

readonly SERVICE_USER=notlost
readonly WEB_UNIT=notlost.service
readonly HELPER_SOCKET_UNIT=notlost-helper.socket
readonly HELPER_UNIT=notlost-helper.service
readonly BACKUP_UNIT=notlost-backup.service
readonly BACKUP_TIMER=notlost-backup.timer
readonly UNITS=("$WEB_UNIT" "$HELPER_SOCKET_UNIT" "$HELPER_UNIT" "$BACKUP_UNIT" "$BACKUP_TIMER")
readonly NODE_MAJOR=24
readonly NODE_MIN_MINOR=11
readonly MIN_SYSTEMD=252
readonly MAX_EXPOSURE=2.0
readonly SECURITY_THRESHOLD=20 # systemd-analyze's threshold is the exposure times ten
readonly DEFAULT_PORT=8480
readonly HEALTH_ATTEMPT_SECONDS=3
# The start check's whole time; NOTLOST_HEALTH_TIMEOUT shortens it for the tests.
readonly HEALTH_TIMEOUT_SECONDS="${NOTLOST_HEALTH_TIMEOUT:-60}"

DESTDIR="${DESTDIR:-}"
export DESTDIR
DESTDIR_SYSTEMD="${DESTDIR_SYSTEMD:-}"

# Paths on the target system (deployment-spec.md, "Paths, owners and modes").
readonly OPT_DIR=/opt/notlost
readonly CURRENT_LINK=$OPT_DIR/current
# Written before an upgrade switches `current`, naming the release it replaced: a rollback goes back
# to that release, and restores only a pre-migration backup that is not older than the marker.
readonly UPGRADE_MARKER=$OPT_DIR/.upgrade-started
readonly CLI_PATH=/usr/local/bin/notlost
readonly CONFIG_DIR=/etc/notlost
readonly CONFIG_FILE=$CONFIG_DIR/config.env
readonly CREDENTIALS_DIR=$CONFIG_DIR/credentials
readonly MASTER_KEY_FILE=$CREDENTIALS_DIR/master.key
readonly DATA_DIR=/var/lib/notlost
readonly BACKUP_DIR=$DATA_DIR/backups
readonly DATABASE_FILE=$DATA_DIR/notlost.db
readonly UNIT_DIR=/etc/systemd/system
readonly SYSUSERS_FILE=/usr/lib/sysusers.d/notlost.conf
# Inside each release: its own installer, for a rollback, and the signing keys it trusts.
readonly INSTALLER_DIR_NAME=installer
readonly TRUSTED_KEYS_DIR_NAME=release-signing-keys
readonly NODE=/usr/bin/node

# deploy/lib sits next to this script in the repository, and inside deploy/ in a release.
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
readonly SCRIPT_DIR
if [[ -d "$SCRIPT_DIR/deploy/lib" ]]; then
  readonly DEPLOY_DIR="$SCRIPT_DIR/deploy"
else
  readonly DEPLOY_DIR="$SCRIPT_DIR"
fi
# shellcheck source=deploy/lib/host-tools.sh
source "$DEPLOY_DIR/lib/host-tools.sh"

# ---------------------------------------------------------------------------------------------------
# Output

if [[ -t 1 ]]; then
  readonly BOLD=$'\e[1m' RED=$'\e[31m' YELLOW=$'\e[33m' RESET=$'\e[0m'
else
  readonly BOLD='' RED='' YELLOW='' RESET=''
fi

step() { printf '%s==>%s %s\n' "$BOLD" "$RESET" "$*"; }
warn() { printf '%swarning:%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }

die() {
  printf '%serror:%s %s\n' "$RED" "$RESET" "$*" >&2
  exit 1
}

# A path on the target system, under DESTDIR when there is one.
target() { printf '%s%s' "$DESTDIR" "$1"; }
in_destdir() { [[ -n "$DESTDIR" ]]; }
# Whether to talk to systemd: always on a real host, only when asked for under DESTDIR.
uses_systemd() { ! in_destdir || [[ -n "$DESTDIR_SYSTEMD" ]]; }

# ---------------------------------------------------------------------------------------------------
# Preflight checks. Each takes what it checks as arguments, so the tests can feed it any host.

# From an os-release file: Debian 12+ or Ubuntu 24.04+ (Proxmox VE is Debian), which use apt.
# shellcheck source=/dev/null # The file is the host's, given as an argument.
check_distribution() {
  local os_release="$1" id version_id pretty_name minimum
  [[ -r "$os_release" ]] || die "cannot read $os_release: is this a systemd-based Linux distribution?"
  # os-release is a shell-compatible key=value file by specification.
  id=$(. "$os_release" && printf '%s' "${ID:-}")
  version_id=$(. "$os_release" && printf '%s' "${VERSION_ID:-}")
  pretty_name=$(. "$os_release" && printf '%s' "${PRETTY_NAME:-$id $version_id}")
  case "$id" in
    debian) minimum=12 ;;
    ubuntu) minimum=24.04 ;;
    *) die "$pretty_name is not supported: install on Debian 12+, Ubuntu 24.04+ or Proxmox VE 8+." ;;
  esac
  version_at_least "$version_id" "$minimum" || die "$pretty_name is too old: this needs $id $minimum or newer."
}

# From `systemctl --version`'s first line, such as "systemd 252 (252.30-1~deb12u2)".
check_systemd_version() {
  local first_line="$1" version
  version=$(awk '{ print $2 }' <<<"$first_line")
  [[ "$version" =~ ^[0-9]+$ ]] || die "cannot tell the systemd version from \"$first_line\"."
  ((version >= MIN_SYSTEMD)) || die "systemd $version is too old: this needs systemd $MIN_SYSTEMD or newer."
}

# From `getconf GNU_LIBC_VERSION`, which only glibc answers ("glibc 2.36").
check_libc() {
  local answer="$1"
  [[ "$answer" == glibc\ * ]] ||
    die "this release is built for glibc; this system's C library is not glibc (musl is not supported)."
}

# Maps `uname -m` to a release architecture.
release_arch_of() {
  case "$1" in
    x86_64 | amd64) printf 'x64' ;;
    aarch64 | arm64) printf 'arm64' ;;
    *) die "the $1 architecture is not supported: install on x86-64 or arm64." ;;
  esac
}

check_arch() {
  local machine="$1" bundle_arch="$2" host_arch
  host_arch=$(release_arch_of "$machine")
  [[ "$host_arch" == "$bundle_arch" ]] ||
    die "this tarball is for linux-$bundle_arch, but this host is linux-$host_arch: download notlost-<version>-linux-$host_arch.tar.gz."
}

check_root() {
  [[ "$1" == 0 ]] || die "run it as root, such as with sudo."
}

# Given `node --version` ("v24.11.1") or nothing when there is no /usr/bin/node: succeeds when it is
# usable, fails (1) when Node must be installed, and refuses another major.
check_node() {
  local version="${1#v}" major minor
  [[ -n "$version" ]] || return 1
  IFS=. read -r major minor _ <<<"$version"
  [[ "$major" == "$NODE_MAJOR" ]] ||
    die "/usr/bin/node is Node $version; NotLost needs Node $NODE_MAJOR and won't replace another major. Remove it, or install on a host without it."
  ((10#$minor >= NODE_MIN_MINOR)) ||
    die "/usr/bin/node is Node $version; NotLost needs Node $NODE_MAJOR.$NODE_MIN_MINOR or newer. Upgrade it, then run this again."
}

# ---------------------------------------------------------------------------------------------------
# The release

# Finds where this script runs from. In the tarball it sits at the root, next to server/ and helper/.
# A release's kept copy sits in <release>/installer/, with the release one level up.
locate_release() {
  if [[ -d "$SCRIPT_DIR/server" && -d "$SCRIPT_DIR/helper" ]]; then
    BUNDLE=$SCRIPT_DIR
    RELEASE_SOURCE=$SCRIPT_DIR
  elif [[ "$(basename "$SCRIPT_DIR")" == "$INSTALLER_DIR_NAME" && -d "$SCRIPT_DIR/../server" && -d "$SCRIPT_DIR/../helper" ]]; then
    BUNDLE=$SCRIPT_DIR
    RELEASE_SOURCE=$(cd "$SCRIPT_DIR/.." && pwd -P)
  else
    die "no server/ and helper/ next to $SCRIPT_DIR: run install.sh from the unpacked release tarball."
  fi
  VERSION=$(read_bundle_file VERSION '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$')
  BUNDLE_ARCH=$(read_bundle_file ARCH '^(x64|arm64)$')
}

read_bundle_file() {
  local file="$BUNDLE/$1" value
  [[ -r "$file" ]] || die "the tarball has no $1: download it again."
  value=$(tr -d '[:space:]' <"$file")
  [[ "$value" =~ $2 ]] || die "the tarball's $1 is not valid: \"$value\"."
  printf '%s' "$value"
}

# ---------------------------------------------------------------------------------------------------
# Packages

install_packages() {
  local node_version="$1"
  step "Installing rsync, cifs-utils, hdparm, smartmontools, gdisk, openssl, curl and ca-certificates"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q --no-install-recommends rsync cifs-utils hdparm smartmontools gdisk openssl ca-certificates curl
  if check_node "$node_version"; then
    step "Using $NODE $node_version"
    return
  fi
  install_node
  check_node "$("$NODE" --version)" || die "Node $NODE_MAJOR did not install to $NODE."
}

# Node 24 from NodeSource. Its signing key ships in the tarball (deploy/keys/), so nothing is trusted
# that the release's SHA256SUMS doesn't cover.
install_node() {
  step "Installing Node $NODE_MAJOR from NodeSource"
  install -d -m 0755 /etc/apt/keyrings /etc/apt/preferences.d
  install -m 0644 "$DEPLOY_DIR/keys/nodesource-deb.asc" /etc/apt/keyrings/nodesource.asc
  printf 'Types: deb\nURIs: https://deb.nodesource.com/node_%s.x\nSuites: nodistro\nComponents: main\nSigned-By: /etc/apt/keyrings/nodesource.asc\n' \
    "$NODE_MAJOR" >/etc/apt/sources.list.d/nodesource.sources
  # The distribution's own nodejs is another major: NodeSource's wins.
  printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' >/etc/apt/preferences.d/nodesource
  apt-get update -q
  apt-get install -y -q nodejs
}

# Warns about the host tools NotLost uses and the installer does not install (deploy/lib/host-tools.sh).
report_host_tools() {
  step "Checking the host tools"
  local line
  while IFS= read -r line; do
    case "$line" in
      ok\ *) printf '  %s\n' "$line" ;;
      *) warn "$line" ;;
    esac
  done < <(check_host_tools || true)
}

# ---------------------------------------------------------------------------------------------------
# Files

# Makes a directory with an owner and mode; DESTDIR runs keep the mode only (they are not root).
make_dir() {
  local path owner="$2" mode="$3"
  path=$(target "$1")
  install -d -m "$mode" "$path"
  chmod "$mode" "$path"
  in_destdir || chown "$owner" "$path"
}

put_file() {
  local source="$1" path owner="$3" mode="$4"
  path=$(target "$2")
  install -D -m "$mode" "$source" "$path"
  in_destdir || chown "$owner" "$path"
}

create_service_user() {
  step "Creating the service user $SERVICE_USER"
  put_file "$DEPLOY_DIR/sysusers/notlost.conf" "$SYSUSERS_FILE" root:root 0644
  in_destdir || systemd-sysusers "$SYSUSERS_FILE"
}

install_system_files() {
  step "Installing the units and the notlost command"
  local unit
  for unit in "${UNITS[@]}"; do
    put_file "$DEPLOY_DIR/systemd/$unit" "$UNIT_DIR/$unit" root:root 0644
  done
  put_file "$DEPLOY_DIR/bin/notlost" "$CLI_PATH" root:root 0755
}

make_directories() {
  step "Creating $CONFIG_DIR and $DATA_DIR"
  make_dir "$OPT_DIR" root:root 0755
  make_dir "$CONFIG_DIR" "root:$SERVICE_USER" 0750
  make_dir "$CREDENTIALS_DIR" root:root 0700
  make_dir "$DATA_DIR" "$SERVICE_USER:$SERVICE_USER" 0700
  make_dir "$BACKUP_DIR" "$SERVICE_USER:$SERVICE_USER" 0700
}

# One line of base64 of 32 random bytes (the format loadSecretKey reads), made once: an existing key
# is never touched.
create_master_key() {
  local key temporary
  key=$(target "$MASTER_KEY_FILE")
  if [[ -e "$key" ]]; then
    step "Keeping the master key $MASTER_KEY_FILE"
    return
  fi
  step "Creating the master key $MASTER_KEY_FILE"
  temporary=$(mktemp "$(dirname "$key")/.master.key.XXXXXX")
  chmod 0600 "$temporary"
  openssl rand -base64 32 >"$temporary"
  in_destdir || chown root:root "$temporary"
  mv -T -- "$temporary" "$key"
}

# The address of the default route's interface, or nothing when there is none.
default_listen_address() {
  local route
  route=$(ip -o route get 1.1.1.1 2>/dev/null || true)
  [[ "$route" =~ [[:space:]]src[[:space:]]+([0-9.]+) ]] && printf '%s' "${BASH_REMATCH[1]}"
  return 0
}

valid_listen_address() {
  [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ || "$1" =~ ^[0-9A-Fa-f:]+:[0-9A-Fa-f:]*$ ]]
}

# Prints the address to bind: --listen, else the answer to a question, else the default.
choose_listen_address() {
  local requested="$1" assume_yes="$2" default answer=""
  if [[ -n "$requested" ]]; then
    valid_listen_address "$requested" || die "\"$requested\" is not an IP address to listen on."
    printf '%s' "$requested"
    return
  fi
  default=$(default_listen_address)
  if [[ -z "$default" ]]; then
    default=127.0.0.1
    warn "found no default route, so NotLost will listen on $default; set NOTLOST_HOST in $CONFIG_FILE."
  fi
  if [[ "$assume_yes" != true && -t 0 ]]; then
    read -r -p "Listen on which LAN address? [$default] " answer || true
  fi
  answer="${answer:-$default}"
  valid_listen_address "$answer" || die "\"$answer\" is not an IP address to listen on."
  printf '%s' "$answer"
}

# Written on the first install only: an existing config is the admin's.
write_config() {
  local requested="$1" assume_yes="$2" config host
  config=$(target "$CONFIG_FILE")
  if [[ -e "$config" ]]; then
    step "Keeping the config $CONFIG_FILE"
    return
  fi
  host=$(choose_listen_address "$requested" "$assume_yes")
  step "Writing the config $CONFIG_FILE (listening on $host:$DEFAULT_PORT)"
  install -m 0640 /dev/null "$config"
  cat >"$config" <<EOF
# NotLost's settings (docs/platform/deployment-spec.md, "config.env"). The installer wrote this
# once and never overwrites it. Restart notlost.service after a change.
NOTLOST_HOST=$host
NOTLOST_PORT=$DEFAULT_PORT
NOTLOST_LOG_LEVEL=info
NOTLOST_PROTECTED_POOLS=
EOF
  chmod 0640 "$config"
  in_destdir || chown "root:$SERVICE_USER" "$config"
}

# The value of KEY in config.env, or nothing.
config_value() {
  local config line
  config=$(target "$CONFIG_FILE")
  [[ -r "$config" ]] || return 0
  while IFS= read -r line; do
    [[ "$line" == "$1="* ]] && printf '%s' "${line#*=}"
  done <"$config"
  return 0
}

# ---------------------------------------------------------------------------------------------------
# Releases

# The release `current` points at, or nothing.
current_release() {
  local link
  link=$(target "$CURRENT_LINK")
  [[ -L "$link" ]] && basename "$(readlink "$link")"
  return 0
}

# Unpacks the release to /opt/notlost/<version> (root-owned, read-only for everyone else), with this
# installer in its installer/ folder. A release that is unpacked already is left as it is.
unpack_release() {
  local opt version_dir staging
  opt=$(target "$OPT_DIR")
  version_dir="$opt/$VERSION"
  [[ ! -d "$version_dir" ]] || return 0
  staging="$opt/.$VERSION.partial"
  rm -rf -- "$staging"
  mkdir -p -- "$staging"
  local part
  for part in server helper "$TRUSTED_KEYS_DIR_NAME"; do
    [[ ! -e "$RELEASE_SOURCE/$part" ]] || cp -R -- "$RELEASE_SOURCE/$part" "$staging/$part"
  done
  mkdir -p -- "$staging/$TRUSTED_KEYS_DIR_NAME" "$staging/$INSTALLER_DIR_NAME"
  # What a rollback to this release runs: this script, its files and the installer that fetched it.
  cp -R -- "$SCRIPT_DIR/install.sh" "$DEPLOY_DIR" "$BUNDLE/VERSION" "$BUNDLE/ARCH" "$staging/$INSTALLER_DIR_NAME/"
  [[ ! -f "$BUNDLE/bootstrap-install.sh" ]] || cp -- "$BUNDLE/bootstrap-install.sh" "$staging/$INSTALLER_DIR_NAME/"
  in_destdir || chown -R -h root:root "$staging"
  chmod -R u+rwX,go+rX,go-w "$staging"
  chmod 0755 "$staging"
  mv -T -- "$staging" "$version_dir"
}

# Points `current` at the version, atomically.
switch_current() {
  local opt
  opt=$(target "$OPT_DIR")
  ln -sfn -- "$1" "$opt/current.new"
  mv -T -- "$opt/current.new" "$opt/current"
}

# After an upgrade, keeps the release in use and the one it replaced (for rollback); removes older ones.
prune_releases() {
  local keep_previous="$1" opt entry name
  opt=$(target "$OPT_DIR")
  for entry in "$opt"/*/; do
    name=$(basename "$entry")
    [[ -L "${entry%/}" || "$name" == "$VERSION" || "$name" == "$keep_previous" ]] && continue
    step "Removing the old release $name"
    rm -rf -- "${entry%/}"
  done
}

# The release to roll back to: the one the last upgrade replaced, as the upgrade marker names it,
# while it is still there. A rollback removes the marker, so a second one refuses rather than going
# forward again to the release it left.
previous_release() {
  local marker name
  marker=$(target "$UPGRADE_MARKER")
  [[ -f "$marker" ]] || return 0
  name=$(<"$marker")
  [[ "$name" =~ ^[0-9A-Za-z.+-]+$ && "$name" != "$(current_release)" ]] || return 0
  [[ -f "$(target "$OPT_DIR/$name/$INSTALLER_DIR_NAME/install.sh")" ]] && printf '%s' "$name"
  return 0
}

# ---------------------------------------------------------------------------------------------------
# Layout

# Every path the install makes, as `path owner:group mode kind`: kind d (folder), f (file) or l
# (symlink), with a ? when it may not exist yet. deployment-spec.md's table lists the same rows.
layout_rows() {
  local unit
  cat <<EOF
$OPT_DIR root:root 755 d
$OPT_DIR/$VERSION root:root 755 d
$OPT_DIR/$VERSION/server root:root 755 d
$OPT_DIR/$VERSION/helper root:root 755 d
$OPT_DIR/$VERSION/$INSTALLER_DIR_NAME root:root 755 d
$OPT_DIR/$VERSION/$TRUSTED_KEYS_DIR_NAME root:root 755 d
$CURRENT_LINK root:root - l
$CLI_PATH root:root 755 f
$CONFIG_DIR root:$SERVICE_USER 750 d
$CONFIG_FILE root:$SERVICE_USER 640 f
$CREDENTIALS_DIR root:root 700 d
$MASTER_KEY_FILE root:root 600 f
$DATA_DIR $SERVICE_USER:$SERVICE_USER 700 d
$DATABASE_FILE $SERVICE_USER:$SERVICE_USER 600 f?
$BACKUP_DIR $SERVICE_USER:$SERVICE_USER 700 d
$SYSUSERS_FILE root:root 644 f
EOF
  for unit in "${UNITS[@]}"; do
    printf '%s/%s root:root 644 f\n' "$UNIT_DIR" "$unit"
  done
}

# Checks every path's kind, mode and (outside DESTDIR) owner; prints each problem and fails on any.
audit_layout() {
  step "Checking the owner and mode of every installed path"
  local problems=0 path owner mode kind actual_owner actual_mode file optional
  while read -r path owner mode kind; do
    file=$(target "$path")
    optional=false
    [[ "$kind" == *\? ]] && optional=true kind=${kind%\?}
    if [[ ! -e "$file" && ! -L "$file" ]]; then
      "$optional" || { warn "missing: $path"; problems=$((problems + 1)); }
      continue
    fi
    case "$kind" in
      d) [[ -d "$file" && ! -L "$file" ]] || { warn "$path is not a folder"; problems=$((problems + 1)); continue; } ;;
      f) [[ -f "$file" && ! -L "$file" ]] || { warn "$path is not a regular file"; problems=$((problems + 1)); continue; } ;;
      l) [[ -L "$file" ]] || { warn "$path is not a symlink"; problems=$((problems + 1)); }; continue ;;
    esac
    actual_mode=$(stat -c '%a' -- "$file")
    [[ "$actual_mode" == "$mode" ]] || { warn "$path has mode $actual_mode, not $mode"; problems=$((problems + 1)); }
    if ! in_destdir; then
      actual_owner=$(stat -c '%U:%G' -- "$file")
      [[ "$actual_owner" == "$owner" ]] || { warn "$path belongs to $actual_owner, not $owner"; problems=$((problems + 1)); }
    fi
  done < <(layout_rows)

  local key_text
  key_text=$(<"$(target "$MASTER_KEY_FILE")")
  [[ "$key_text" =~ ^[A-Za-z0-9+/]{43}=$ ]] || { warn "$MASTER_KEY_FILE is not one line of base64 of 32 bytes"; problems=$((problems + 1)); }

  # The release is read-only for everyone but root: nothing in it is writable by group or others.
  local writable
  writable=$(find "$(target "$OPT_DIR/$VERSION")" ! -type l -perm /022 -print -quit)
  [[ -z "$writable" ]] || { warn "$writable is writable by others"; problems=$((problems + 1)); }
  if ! in_destdir; then
    writable=$(find "$(target "$OPT_DIR/$VERSION")" ! -user root -print -quit)
    [[ -z "$writable" ]] || { warn "$writable does not belong to root"; problems=$((problems + 1)); }
  fi

  ((problems == 0)) || die "$problems path(s) don't have the owner or mode docs/platform/deployment-spec.md lists."
}

# ---------------------------------------------------------------------------------------------------
# Starting, checking and rolling back

reload_systemd() {
  step "Reloading systemd"
  systemctl daemon-reload
}

# The URL of the health route, for the address the web process binds.
health_url() {
  local host port
  host=$(config_value NOTLOST_HOST)
  port=$(config_value NOTLOST_PORT)
  case "${host:-127.0.0.1}" in
    0.0.0.0 | '') host=127.0.0.1 ;;
    ::) host='[::1]' ;;
    *:*) host="[$host]" ;;
  esac
  printf 'http://%s:%s/api/health' "$host" "${port:-$DEFAULT_PORT}"
}

# Succeeds when the health route answers 200 within the start check's time, each attempt capped.
wait_for_health() {
  local url="$1" code deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
  while :; do
    code=$(curl --silent --max-time "$HEALTH_ATTEMPT_SECONDS" --output /dev/null --write-out '%{http_code}' "$url" || true)
    [[ "$code" == 200 ]] && return 0
    ((SECONDS < deadline)) || return 1
    sleep 1
  done
}

# Restarts the helper (when running: this cancels runs in progress, which the sync marks interrupted)
# and the web process, then waits for it to answer. Type=notify makes the restart itself wait for the
# process to finish its migrations and listen. Fails when either does not happen.
restart_and_check() {
  if systemctl is-active --quiet "$HELPER_UNIT"; then
    step "Restarting $HELPER_UNIT"
    systemctl restart "$HELPER_UNIT" || return 1
  fi
  step "Restarting $WEB_UNIT (it runs pending migrations first)"
  systemctl restart "$WEB_UNIT" || return 1
  step "Waiting for $(health_url)"
  wait_for_health "$(health_url)"
}

enable_units() {
  step "Enabling the helper socket, the web service and the backup timer"
  systemctl enable "$HELPER_SOCKET_UNIT" "$WEB_UNIT" "$BACKUP_TIMER"
  systemctl start "$HELPER_SOCKET_UNIT"
}

check_unit_exposure() {
  local unit="$1" report
  if ! report=$(systemd-analyze security --no-pager --threshold="$SECURITY_THRESHOLD" "$unit" 2>&1); then
    printf '%s\n' "$report" >&2
    die "$unit's exposure is above $MAX_EXPOSURE; was the unit or a drop-in changed?"
  fi
  grep -F 'Overall exposure level' <<<"$report" || true
}

check_exposure() {
  local unit
  for unit in "$WEB_UNIT" "$BACKUP_UNIT"; do
    step "Checking $unit's sandbox (systemd-analyze security, exposure $MAX_EXPOSURE or less)"
    check_unit_exposure "$unit"
  done
  # The helper has no mount namespace and runs as root, so its exposure is only reported.
  step "The helper's sandbox exposure (reported, not checked; deployment-spec.md says why)"
  systemd-analyze security --no-pager "$HELPER_UNIT" 2>&1 | grep -F 'Overall exposure level' || true
}

# Puts the newest pre-migration backup that is not older than the upgrade marker back as the database.
# Without such a backup (no migration ran) the database is left as it is.
restore_pre_migration_backup() {
  local marker backups database backup="" candidate
  marker=$(target "$UPGRADE_MARKER")
  backups=$(target "$BACKUP_DIR")
  database=$(target "$DATABASE_FILE")
  if [[ -e "$marker" ]]; then
    # The names carry a UTC timestamp, so the last one sorted is the newest.
    for candidate in "$backups"/pre-migration-*.sqlite; do
      [[ ! "$marker" -nt "$candidate" ]] && backup="$candidate"
    done
  fi
  if [[ -z "$backup" ]]; then
    step "No migration ran in the failed start, so the database is left as it is"
    return 0
  fi
  step "Restoring the database from $(basename "$backup"); changes since the upgrade started are lost"
  # Errors are checked one by one: this runs where errexit is off (after `||`).
  cp -- "$backup" "$database.restoring" || die "could not copy $backup."
  chmod 0600 "$database.restoring" || die "could not restrict $database.restoring."
  in_destdir || chown "$SERVICE_USER:$SERVICE_USER" "$database.restoring" || die "could not chown $database.restoring."
  rm -f -- "$database-wal" "$database-shm"
  mv -T -- "$database.restoring" "$database" || die "could not restore $database."
}

# Rolls back to the previous release: stops the web process, restores the database, and has the
# previous release's own installer put its system files back and start it.
roll_back_to() {
  local previous="$1" installer
  installer=$(target "$OPT_DIR/$previous/$INSTALLER_DIR_NAME/install.sh")
  [[ -f "$installer" ]] || die "release $previous has no installer to roll back with."
  step "Rolling back to $previous"
  systemctl stop "$WEB_UNIT" || true
  restore_pre_migration_backup
  rm -f -- "$(target "$UPGRADE_MARKER")"
  bash "$installer" --activate
}

# --activate: what a rollback runs from the release it goes back to. It installs this release's system
# files, makes it `current` and starts it; it never rolls back again.
activate_main() {
  locate_release
  [[ -d "$(target "$OPT_DIR/$VERSION")" ]] || die "release $VERSION is not in $OPT_DIR."
  install_system_files
  switch_current "$VERSION"
  if uses_systemd; then
    reload_systemd
    enable_units
    restart_and_check || die "release $VERSION did not start either; see journalctl -u notlost."
  fi
  audit_layout
  printf '\n%sNotLost %s is active again.%s\n' "$BOLD" "$VERSION" "$RESET"
}

# --rollback: by hand, the same as the automatic rollback of a failed upgrade.
rollback_main() {
  in_destdir || check_root "$(id -u)"
  local previous
  previous=$(previous_release)
  [[ -n "$previous" ]] || die "there is no previous release in $OPT_DIR to roll back to."
  roll_back_to "$previous"
}

# ---------------------------------------------------------------------------------------------------
# Uninstall

# Whether stdin is a terminal: only a person typing there may confirm --purge, never a pipe or a
# script. The tests override it, as they have no terminal.
has_terminal() { [[ -t 0 ]]; }

# Asks for "purge notlost", typed on the terminal; dies, before anything is removed, otherwise.
confirm_purge() {
  has_terminal || die "--purge needs you to type a confirmation on a terminal, and there is none here. Nothing changed."
  local answer=""
  printf '%s--purge deletes %s, %s (the master key, the database and its backups) and the user %s.%s\n' \
    "$YELLOW" "$CONFIG_DIR" "$DATA_DIR" "$SERVICE_USER" "$RESET" >&2
  printf 'Type "purge notlost" to go on: ' >&2
  read -r answer || true
  [[ "$answer" == "purge notlost" ]] || die "the confirmation was not \"purge notlost\". Nothing changed."
}

# --uninstall: removes the release, the units and the notlost command, and keeps config, the master
# key, data, the service user and its sysusers.d file. --purge removes those too. `notlost uninstall`
# runs this from a copy of the release's installer/, outside the /opt/notlost it removes.
uninstall_main() {
  local purge="$1"
  in_destdir || check_root "$(id -u)"
  # Asked before step one: without a terminal or the exact words, nothing changes.
  [[ "$purge" != true ]] || confirm_purge

  local unit
  if uses_systemd; then
    step "Stopping and disabling $WEB_UNIT, $BACKUP_TIMER and $HELPER_SOCKET_UNIT"
    # A unit that is already gone is no reason to stop half-way.
    systemctl disable --now "$WEB_UNIT" "$BACKUP_TIMER" "$HELPER_SOCKET_UNIT" || warn "systemctl disable --now failed; going on."
    systemctl stop "$HELPER_UNIT" "$BACKUP_UNIT" || warn "systemctl stop failed; going on."
  fi
  step "Removing the units and the notlost command"
  for unit in "${UNITS[@]}"; do
    rm -f -- "$(target "$UNIT_DIR/$unit")"
  done
  if uses_systemd; then reload_systemd; fi
  rm -f -- "$(target "$CLI_PATH")"
  step "Removing $OPT_DIR"
  rm -rf -- "$(target "$OPT_DIR")"

  if [[ "$purge" != true ]]; then
    printf '\n%sNotLost is uninstalled.%s Kept: %s (config and the master key), %s (the database and its backups), the user %s and %s.\n' \
      "$BOLD" "$RESET" "$CONFIG_DIR" "$DATA_DIR" "$SERVICE_USER" "$SYSUSERS_FILE"
    return 0
  fi
  step "Removing $CONFIG_DIR, $DATA_DIR, $SYSUSERS_FILE and the user $SERVICE_USER"
  rm -rf -- "$(target "$CONFIG_DIR")" "$(target "$DATA_DIR")"
  rm -f -- "$(target "$SYSUSERS_FILE")"
  if ! in_destdir; then
    if getent passwd "$SERVICE_USER" >/dev/null; then userdel "$SERVICE_USER"; fi
    if getent group "$SERVICE_USER" >/dev/null; then groupdel "$SERVICE_USER"; fi
  fi
  printf '\n%sNotLost and all its config and data are removed.%s\n' "$BOLD" "$RESET"
}

print_finish() {
  local upgraded_from="$1"
  printf '\n%sNotLost %s is installed and running.%s\n' "$BOLD" "$VERSION" "$RESET"
  if [[ -n "$upgraded_from" ]]; then
    printf 'Upgraded from %s, which is kept in %s/%s for a rollback: sudo notlost rollback.\n' \
      "$upgraded_from" "$OPT_DIR" "$upgraded_from"
    printf 'An upgrade restarts the helper, which cancels runs in progress; the sync marks them interrupted.\n'
  else
    printf '\nSet the admin password with: sudo notlost reset-admin\n'
  fi
  cat <<EOF

The site listens on $(config_value NOTLOST_HOST):$(config_value NOTLOST_PORT).

${YELLOW}Keep a copy of $MASTER_KEY_FILE somewhere apart from the backups.${RESET}
Without it, the encrypted secrets in a backup (the SMB passwords) can't be recovered. The daily
backups in $BACKUP_DIR don't include it.
EOF
}

# ---------------------------------------------------------------------------------------------------
# Install

install_main() {
  local listen="$1" assume_yes="$2"
  locate_release
  [[ -f "$RELEASE_SOURCE/server/dist/main.js" ]] || die "the tarball has no server/dist/main.js: download it again."

  local node_version=""
  if in_destdir; then
    step "Laying NotLost $VERSION out under $DESTDIR (no packages, users or systemd)"
  else
    check_root "$(id -u)"
    step "Checking this host"
    check_distribution /etc/os-release
    check_systemd_version "$(systemctl --version | head -n 1)"
    check_libc "$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
    check_arch "$(uname -m)" "$BUNDLE_ARCH"
    [[ -x "$NODE" ]] && node_version=$("$NODE" --version)
    check_node "$node_version" || true
    install_packages "$node_version"
  fi
  report_host_tools

  create_service_user
  make_directories
  create_master_key
  write_config "$listen" "$assume_yes"

  local previous
  previous=$(current_release)
  [[ "$previous" != "$VERSION" ]] || previous=""
  step "Installing release $VERSION in $OPT_DIR/$VERSION"
  unpack_release
  install_system_files
  uses_systemd && { reload_systemd; enable_units; }

  # The marker comes first: a pre-migration backup the start writes is newer than it.
  [[ -z "$previous" ]] || printf '%s\n' "$previous" >"$(target "$UPGRADE_MARKER")"
  switch_current "$VERSION"

  if uses_systemd; then
    if ! restart_and_check; then
      if [[ -n "$previous" ]]; then
        warn "$VERSION did not start."
        roll_back_to "$previous" || true
        die "the upgrade to $VERSION failed and $previous is active again; see journalctl -u notlost."
      fi
      die "$WEB_UNIT did not start; see journalctl -u notlost."
    fi
    systemctl start "$BACKUP_TIMER"
    in_destdir || check_exposure
  fi
  audit_layout
  [[ -z "$previous" ]] || prune_releases "$previous"
  print_finish "$previous"
}

# ---------------------------------------------------------------------------------------------------

usage() {
  cat <<'EOF'
Usage: sudo ./install.sh [options]

Installs this NotLost release, or upgrades an existing install to it.

Options:
  --listen ADDRESS   The LAN address to listen on, on a first install (asked for, or the address of
                     the default route's interface with --yes).
  --yes              Take the defaults instead of asking.
  --rollback         Go back to the previous release and restore the pre-migration database backup.
  --uninstall        Remove the release, the units and the notlost command; keep the config, the
                     master key, the data and the service user.
  --purge            With --uninstall: remove the config, the master key, the data and the service
                     user too, after you type "purge notlost" on a terminal.
  -h, --help         Show this help.
EOF
}

main() {
  local listen="" assume_yes=false action=install purge=false
  while (($# > 0)); do
    case "$1" in
      --listen) (($# >= 2)) || die "--listen needs an address."; listen="$2"; shift ;;
      --listen=*) listen="${1#*=}" ;;
      --yes | -y) assume_yes=true ;;
      --rollback) action=rollback ;;
      --activate) action=activate ;;
      --uninstall) action=uninstall ;;
      --purge) purge=true ;;
      -h | --help) usage; return 0 ;;
      *) usage >&2; die "unknown option \"$1\"." ;;
    esac
    shift
  done
  [[ "$purge" != true || "$action" == uninstall ]] || die "--purge goes with --uninstall only."
  case "$action" in
    install) install_main "$listen" "$assume_yes" ;;
    rollback) rollback_main ;;
    activate) activate_main ;;
    uninstall) uninstall_main "$purge" ;;
  esac
}

# Skipped when the tests source this file.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
