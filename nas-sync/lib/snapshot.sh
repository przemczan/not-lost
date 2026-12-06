#!/usr/bin/env bash

snapshot_list_text() {
    local pool="$1"
    zfs list -t snapshot -o name,creation,used -r "$pool" 2>&1
}

snapshot_remove() {
    local snapshot_name="$1"
    zfs destroy "$snapshot_name"
}

snapshot_create_cron() {
    TZ=UTC /usr/sbin/sanoid --cron
    log_info "Snapshots created for all datasets."
}
