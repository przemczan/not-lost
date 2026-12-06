#!/usr/bin/env bash

zfs_pool_imported() {
    local pool="$1"
    zpool list -H -o name 2>/dev/null | grep -qxF "$pool"
}

zfs_pool_mounted_datasets() {
    local pool="$1"
    zfs list -r -H -t filesystem -o name,mounted "$pool" 2>/dev/null | awk '$2 == "yes" { print $1 }'
}

zfs_pool_unmount_all() {
    local pool="$1"
    local dataset
    local failed=0

    if [[ -z "$(zfs_pool_mounted_datasets "$pool")" ]]; then
        return 0
    fi

    log_info "Unmounting datasets for pool $pool..."
    while IFS= read -r dataset; do
        [[ -n "$dataset" ]] || continue
        if ! zfs umount "$dataset"; then
            log_error "Failed to unmount $dataset"
            failed=1
        fi
    done < <(zfs_pool_mounted_datasets "$pool" | tac)

    if [[ -n "$(zfs_pool_mounted_datasets "$pool")" ]]; then
        log_error "Pool $pool still has mounted datasets."
        return 1
    fi

    return $failed
}

zfs_ensure_pool_exported() {
    local pool="$1"
    local auto_umount="${2:-false}"

    if ! zfs_pool_imported "$pool"; then
        return 0
    fi

    if [[ -n "$(zfs_pool_mounted_datasets "$pool")" ]]; then
        if [[ "$auto_umount" != "true" ]]; then
            return 2
        fi
        if ! zfs_pool_unmount_all "$pool"; then
            return 1
        fi
    fi

    zfs_pool_export "$pool"
}

zfs_pool_import() {
    local pool="$1"
    if zfs_pool_imported "$pool"; then
        log_info "Pool $pool already imported, skipping."
        return 0
    fi

    log_info "Importing pool $pool..."
    zpool import -f "$pool"
}

zfs_pool_export() {
    local pool="$1"
    log_info "Exporting pool $pool..."
    zpool export "$pool"
}

zfs_mount_all() {
    log_info "Mounting ZFS datasets..."
    zfs mount -a
}

# Mounts only this pool's not-yet-mounted datasets (canmount != off). Unlike
# `zfs mount -a`, this also mounts canmount=noauto datasets, matching what an
# explicit `zfs mount <dataset>` does for them.
zfs_pool_mount_all() {
    local pool="$1"
    local dataset
    local failed=0

    log_info "Mounting datasets for pool $pool..."
    while IFS= read -r dataset; do
        [[ -n "$dataset" ]] || continue
        if ! zfs mount "$dataset"; then
            log_error "Failed to mount $dataset"
            failed=1
        fi
    done < <(zfs list -H -t filesystem -o name,mounted,canmount -r "$pool" 2>/dev/null \
        | awk '$2 == "no" && $3 != "off" { print $1 }')

    return $failed
}

zfs_pool_status_text() {
    local pool="$1"
    {
        echo "=== zpool list ==="
        zpool list "$pool" 2>&1
        echo ""
        echo "=== zpool status ==="
        zpool status "$pool" 2>&1
        echo ""
        echo "=== zfs list ==="
        zfs list -r "$pool" 2>&1
    }
}
