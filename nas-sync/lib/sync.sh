#!/usr/bin/env bash

sync_build_rsync_options() {
    local base_options="$1"
    local dry_run="$2"
    if [[ "$dry_run" == "true" ]]; then
        echo "n${base_options}"
    else
        echo "$base_options"
    fi
}

# Every sync shares one mount point, so a second sync at the same time could unmount or cover the first one's share
# and mirror the wrong share, or an empty folder, into its destination. Held until sync_unlock or the process ends.
sync_lock() {
    local lock_file
    lock_file="$(dirname "$CONFIG_FILE")/sync.lock"
    if ! exec {SYNC_LOCK_FD}>>"$lock_file"; then
        log_error "Cannot open the sync lock: $lock_file"
        return 1
    fi
    if ! flock -n "$SYNC_LOCK_FD"; then
        log_error "Another sync is running (lock: $lock_file)."
        sync_unlock
        return 1
    fi
}

sync_unlock() {
    if [[ -n "${SYNC_LOCK_FD:-}" ]]; then
        exec {SYNC_LOCK_FD}>&-
        unset SYNC_LOCK_FD
    fi
}

# The destination must be inside a mounted dataset of the device's pool: with the pool not imported or the dataset
# not mounted, rsync would fill the bare folder beneath it, on the root filesystem.
sync_destination_on_pool() {
    local destination="$1"
    local pool="$2"
    local fstype source
    read -r fstype source < <(findmnt -n -o FSTYPE,SOURCE --target "$destination") || return 1
    [[ -n "$pool" && "$fstype" == "zfs" && ("$source" == "$pool" || "$source" == "$pool/"*) ]]
}

sync_ensure_mount_clear() {
    local mount_path="$1"

    if mount | grep -qF " $mount_path "; then
        log_info "Mount point $mount_path is mounted. Unmounting..."
        umount -R "$mount_path"
    fi

    if mount | grep -qF " $mount_path "; then
        log_error "Mount point $mount_path is still mounted."
        return 1
    fi

    return 0
}

sync_run_task() {
    local task_json="$1"
    local dry_run="$2"
    local rsync_options="$3"
    local mount_path="$4"
    local pool="$5"

    local task_id source destination username password
    task_id="$(jq -r '.id' <<<"$task_json")"
    source="$(jq -r '.source' <<<"$task_json")"
    destination="$(jq -r '.destination' <<<"$task_json")"
    username="$(jq -r '.username' <<<"$task_json")"
    password="$(jq -r '.password' <<<"$task_json")"

    log_header "Sync: $task_id"
    log_info "$(date +"%FT%T") — $source => $destination"

    if [[ ! -d "$destination" ]]; then
        log_error "Destination path does not exist: $destination"
        return 1
    fi

    if ! sync_destination_on_pool "$destination" "$pool"; then
        log_error "Destination is not on a mounted dataset of pool ${pool:-(none)}: $destination"
        return 1
    fi

    if ! sync_ensure_mount_clear "$mount_path"; then
        return 1
    fi

    local cred_file
    cred_file="$(mktemp)"
    chmod 600 "$cred_file"
    printf 'username=%s\npassword=%s\n' "$username" "$password" >"$cred_file"

    log_info "Mounting SMB share: $source => $mount_path"
    if ! /sbin/mount.cifs "$source" "$mount_path" -o "ro,credentials=$cred_file"; then
        log_error "Failed to mount: $source"
        rm -f "$cred_file"
        return 1
    fi
    rm -f "$cred_file"

    local effective_options
    effective_options="$(sync_build_rsync_options "$rsync_options" "$dry_run")"
    log_info "Synchronizing..."
    log_info "=> rsync -${effective_options} --stats --delete $mount_path/ $destination"
    rsync "-${effective_options}" --stats --delete "$mount_path/" "$destination"
    local rsync_status=$?

    log_info "Unmounting SMB share $source"
    umount -R "$mount_path"

    return $rsync_status
}

sync_run_tasks() {
    local device_id="$1"
    shift
    local task_ids=("$@")

    local dry_run="${SYNC_DRY_RUN:-false}"
    local snapshot="${SYNC_SNAPSHOT:-false}"
    local sleep_after="${SYNC_SLEEP_AFTER:-false}"
    local mount_path rsync_options bus_id pool

    mount_path="$(config_mount_path)"
    rsync_options="$(config_rsync_options)"
    bus_id="$device_id"
    pool="$(device_pool "$device_id")"

    if [[ ${#task_ids[@]} -eq 0 ]]; then
        log_error "No tasks selected."
        return 1
    fi

    if ! sync_ensure_mount_clear "$mount_path"; then
        return 1
    fi

    local task_id task_json failed=0
    for task_id in "${task_ids[@]}"; do
        task_json="$(task_by_id "$task_id")"
        if [[ -z "$task_json" ]]; then
            log_error "Task not found: $task_id"
            failed=1
            continue
        fi
        if ! sync_run_task "$task_json" "$dry_run" "$rsync_options" "$mount_path" "$pool"; then
            failed=1
        fi
    done

    if [[ "$snapshot" == "true" && "$dry_run" == "false" ]]; then
        snapshot_create_cron
    fi

    if [[ "$sleep_after" == "true" && "$dry_run" == "false" ]]; then
        log_info ""
        log_info "Waiting before shutdown..."
        sleep 3
        if ! usb_standby "$bus_id" "$pool"; then
            failed=1
        fi
    fi

    return $failed
}
