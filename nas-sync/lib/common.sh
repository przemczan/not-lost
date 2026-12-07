#!/usr/bin/env bash

NAS_SYNC_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -n "${NAS_SYNC_CONFIG:-}" ]]; then
    CONFIG_FILE="$NAS_SYNC_CONFIG"
else
    CONFIG_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/nas-sync/config.json"
fi

CONFIG_EXAMPLE="$NAS_SYNC_ROOT/config.example.json"

require_command() {
    local command_name="$1"
    local install_hint="$2"
    if ! command -v "$command_name" >/dev/null 2>&1; then
        echo "Missing required command: $command_name"
        echo "$install_hint"
        local script_dir root_dir
        script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        root_dir="$(cd "$script_dir/.." && pwd)"
        if [[ -f "$root_dir/install-deps.sh" ]]; then
            echo ""
            echo "Run on your NAS:"
            echo "  sudo $root_dir/install-deps.sh"
        fi
        exit 1
    fi
}

require_core_deps() {
    require_command jq "Install jq:
  Debian/Ubuntu/Proxmox: sudo apt-get install jq
  Alpine:                sudo apk add jq"
    require_command flock "Install util-linux:
  Debian/Ubuntu/Proxmox: sudo apt-get install util-linux
  Alpine:                sudo apk add util-linux"
    require_command findmnt "Install util-linux:
  Debian/Ubuntu/Proxmox: sudo apt-get install util-linux
  Alpine:                sudo apk add util-linux"
}

require_tui_deps() {
    require_core_deps
    require_command dialog "Install dialog:
  Debian/Ubuntu/Proxmox: sudo apt-get install dialog
  Alpine:                sudo apk add dialog"
}

ensure_config_file() {
    if [[ -f "$CONFIG_FILE" ]]; then
        return 0
    fi

    if [[ ! -f "$CONFIG_EXAMPLE" ]]; then
        echo "Config not found and no example available at $CONFIG_EXAMPLE"
        exit 1
    fi

    mkdir -p "$(dirname "$CONFIG_FILE")"
    cp "$CONFIG_EXAMPLE" "$CONFIG_FILE"
    chmod 600 "$CONFIG_FILE"
}

load_config() {
    ensure_config_file
    CONFIG_JSON="$(cat "$CONFIG_FILE")"
}

# Callers pass jq's output unchecked, so a failed jq gives "" here: refuse anything but a JSON object, and replace the
# file by rename so a full disk or a crash never leaves it empty or half written.
save_config() {
    local updated_json="$1"
    if ! jq -e 'type == "object"' <<<"$updated_json" >/dev/null 2>&1; then
        log_error "Not saving the config: the change did not produce valid JSON. $CONFIG_FILE is unchanged."
        return 1
    fi
    mkdir -p "$(dirname "$CONFIG_FILE")"
    local temp_file
    temp_file="$(mktemp "$CONFIG_FILE.XXXXXX")" || return 1
    if ! printf '%s\n' "$updated_json" >"$temp_file" || ! chmod 600 "$temp_file" || ! mv -f "$temp_file" "$CONFIG_FILE"; then
        rm -f "$temp_file"
        log_error "Not saving the config: writing $CONFIG_FILE failed."
        return 1
    fi
    CONFIG_JSON="$updated_json"
}

config_get() {
    local query="$1"
    jq -r "$query" <<<"$CONFIG_JSON"
}

config_mount_path() {
    config_get '.mount_path // "/mnt/sync_share"'
}

config_rsync_options() {
    config_get '.rsync_options // "artzh"'
}

device_by_id() {
    local device_id="$1"
    jq -c --arg id "$device_id" '.devices[] | select(.id == $id)' <<<"$CONFIG_JSON"
}

device_label() {
    local device_id="$1"
    jq -r --arg id "$device_id" '.devices[] | select(.id == $id) | .label // .id' <<<"$CONFIG_JSON"
}

device_pool() {
    local device_id="$1"
    jq -r --arg id "$device_id" '.devices[] | select(.id == $id) | .pool' <<<"$CONFIG_JSON"
}

configured_device_ids() {
    jq -r '.devices[].id' <<<"$CONFIG_JSON"
}

tasks_for_device() {
    local device_id="$1"
    jq -c --arg id "$device_id" '.sync_tasks[] | select(.device_id == $id)' <<<"$CONFIG_JSON"
}

enabled_tasks_for_device() {
    local device_id="$1"
    jq -c --arg id "$device_id" '.sync_tasks[] | select(.device_id == $id and .enabled == true)' <<<"$CONFIG_JSON"
}

task_by_id() {
    local task_id="$1"
    jq -c --arg id "$task_id" '.sync_tasks[] | select(.id == $id)' <<<"$CONFIG_JSON"
}

add_device() {
    local device_id="$1"
    local label="$2"
    local pool="$3"
    local updated
    updated="$(jq --arg id "$device_id" --arg label "$label" --arg pool "$pool" \
        '.devices += [{"id": $id, "label": $label, "pool": $pool}]' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

update_device() {
    local device_id="$1"
    local label="$2"
    local pool="$3"
    local updated
    updated="$(jq --arg id "$device_id" --arg label "$label" --arg pool "$pool" \
        '(.devices[] | select(.id == $id)) |= . + {"label": $label, "pool": $pool}' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

remove_device() {
    local device_id="$1"
    local updated
    updated="$(jq --arg id "$device_id" \
        '.devices = [.devices[] | select(.id != $id)] | .sync_tasks = [.sync_tasks[] | select(.device_id != $id)]' \
        <<<"$CONFIG_JSON")"
    save_config "$updated"
}

add_sync_task() {
    local task_json="$1"
    local updated
    updated="$(jq --argjson task "$task_json" '.sync_tasks += [$task]' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

update_sync_task() {
    local task_id="$1"
    local task_json="$2"
    local updated
    updated="$(jq --arg id "$task_id" --argjson task "$task_json" \
        '(.sync_tasks[] | select(.id == $id)) |= $task' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

set_sync_task_enabled() {
    local task_id="$1"
    local enabled="$2"
    local updated
    updated="$(jq --arg id "$task_id" --argjson enabled "$enabled" \
        '(.sync_tasks[] | select(.id == $id)) |= . + {"enabled": $enabled}' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

remove_sync_task() {
    local task_id="$1"
    local updated
    updated="$(jq --arg id "$task_id" '.sync_tasks = [.sync_tasks[] | select(.id != $id)]' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

source_libs() {
    # shellcheck source=lib/usb.sh
    source "$NAS_SYNC_ROOT/lib/usb.sh"
    # shellcheck source=lib/zfs.sh
    source "$NAS_SYNC_ROOT/lib/zfs.sh"
    # shellcheck source=lib/sync.sh
    source "$NAS_SYNC_ROOT/lib/sync.sh"
    # shellcheck source=lib/snapshot.sh
    source "$NAS_SYNC_ROOT/lib/snapshot.sh"
    # shellcheck source=lib/cron.sh
    source "$NAS_SYNC_ROOT/lib/cron.sh"
    # shellcheck source=lib/dialog-ui.sh
    source "$NAS_SYNC_ROOT/lib/dialog-ui.sh"
}

log_header() {
    echo "=== $1 ==="
}

log_info() {
    echo "$1"
}

log_error() {
    echo "ERROR: $1" >&2
}
