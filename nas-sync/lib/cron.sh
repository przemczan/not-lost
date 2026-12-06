#!/usr/bin/env bash

# Manages per-device crontab entries. Each managed line ends with a unique
# "# nas-sync-device:<device_id>" comment so it can be found/replaced/removed
# without touching entries the user (or another tool) added by hand. One
# schedule per device runs every enabled sync task for that device in a
# single wake/sleep cycle (see sync-to-usb.sh's --device path).

require_cron_deps() {
    require_command crontab "Install cron:
  Debian/Ubuntu/Proxmox: sudo apt-get install cron
  Alpine:                sudo apk add cronie"
}

cron_available() {
    command -v crontab >/dev/null 2>&1
}

cron_log_dir() {
    echo "$(dirname "$CONFIG_FILE")/logs"
}

cron_device_tag() {
    printf '# nas-sync-device:%s' "$1"
}

# Legacy tag from the per-task scheduling this replaced. Kept only so
# cron_set_device/cron_remove_device can sweep away any leftover lines a
# device's tasks may still have from before this change - never exposed to
# the TUI as a scheduling mechanism itself.
cron_legacy_task_tag() {
    printf '# nas-sync-task:%s' "$1"
}

cron_read() {
    crontab -l 2>/dev/null || true
}

cron_write() {
    printf '%s\n' "$1" | crontab -
}

# Drops every crontab line matching any of the given tags (exact suffix match).
cron_remove_lines() {
    local tag line result=""
    while IFS= read -r line; do
        local matched=false
        for tag in "$@"; do
            if [[ "$line" == *"$tag" ]]; then
                matched=true
                break
            fi
        done
        $matched && continue
        result+="$line"$'\n'
    done < <(cron_read)

    printf '%s' "$result"
}

# All tags that must be swept for a device: its own schedule line plus any
# legacy per-task lines belonging to its current tasks.
cron_device_tags() {
    local device_id="$1"
    local tags=()
    tags+=("$(cron_device_tag "$device_id")")
    local task_id
    while IFS= read -r task_id; do
        [[ -n "$task_id" ]] || continue
        tags+=("$(cron_legacy_task_tag "$task_id")")
    done < <(tasks_for_device "$device_id" | jq -r '.id')
    printf '%s\n' "${tags[@]}"
}

cron_device_command() {
    local device_id="$1"
    local snapshot="$2"
    local log_dir="$3"
    local cmd

    cmd="mkdir -p '$log_dir' && '$NAS_SYNC_ROOT/sync-to-usb.sh' --yes --device '$device_id'"
    [[ "$snapshot" == "true" ]] && cmd+=" --snapshot"
    cmd+=" >> '$log_dir/${device_id}.log' 2>&1"

    printf '%s' "$cmd"
}

# 5-field check only (minute hour day month weekday) — not full cron syntax validation.
cron_validate_schedule() {
    local -a fields
    read -ra fields <<<"$1"
    [[ ${#fields[@]} -eq 5 ]]
}

cron_set_device() {
    require_cron_deps
    local device_id="$1"
    local schedule="$2"
    local snapshot="$3"
    local log_dir command tag remaining new_line
    local -a tags

    log_dir="$(cron_log_dir)"
    command="$(cron_device_command "$device_id" "$snapshot" "$log_dir")"
    tag="$(cron_device_tag "$device_id")"
    new_line="${schedule} ${command} ${tag}"
    # readarray splits strictly on newlines, preserving the space inside each
    # tag ("# nas-sync-device:...") - unquoted $(...) word-splitting would break it.
    readarray -t tags < <(cron_device_tags "$device_id")
    # $(...) strips the trailing newline cron_remove_lines leaves after the
    # last line, so splice explicitly instead of relying on it being preserved.
    remaining="$(cron_remove_lines "${tags[@]}")"

    if [[ -n "$remaining" ]]; then
        cron_write "${remaining}"$'\n'"${new_line}"
    else
        cron_write "$new_line"
    fi
}

cron_remove_device() {
    local device_id="$1"
    cron_available || return 0
    local remaining
    local -a tags
    readarray -t tags < <(cron_device_tags "$device_id")
    remaining="$(cron_remove_lines "${tags[@]}")"
    if [[ -z "$remaining" ]]; then
        crontab -r 2>/dev/null || true
    else
        cron_write "$remaining"
    fi
}

cron_get_device_line() {
    local device_id="$1"
    local tag line
    tag="$(cron_device_tag "$device_id")"

    while IFS= read -r line; do
        if [[ "$line" == *"$tag" ]]; then
            printf '%s' "$line"
            return 0
        fi
    done < <(cron_read)

    return 1
}

# First 5 whitespace-separated fields of the managed line, or empty if unscheduled.
cron_device_schedule() {
    local line
    line="$(cron_get_device_line "$1")" || return 0
    awk '{print $1, $2, $3, $4, $5}' <<<"$line"
}
