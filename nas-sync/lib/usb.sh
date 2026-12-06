#!/usr/bin/env bash

USB_SYSFS_DRIVER="/sys/bus/usb/drivers/usb"
USB_SYSFS_DEVICES="/sys/bus/usb/devices"

usb_is_bound() {
    local bus_id="$1"
    ls "$USB_SYSFS_DRIVER" 2>/dev/null | grep -qxF "$bus_id"
}

usb_device_exists() {
    local bus_id="$1"
    [[ -e "$USB_SYSFS_DEVICES/$bus_id" ]]
}

usb_get_status() {
    local bus_id="$1"
    if usb_is_bound "$bus_id"; then
        echo "active"
    elif usb_device_exists "$bus_id"; then
        echo "asleep"
    else
        echo "unknown"
    fi
}

usb_status_label() {
    local status="$1"
    case "$status" in
        active) echo "[active]" ;;
        asleep) echo "[asleep]" ;;
        *) echo "[unknown]" ;;
    esac
}

usb_list_discovered() {
    local device_id
    for device_id in "$USB_SYSFS_DEVICES"/*; do
        device_id="$(basename "$device_id")"
        case "$device_id" in
            usb[0-9]*|*:*|*.*.*.*) continue ;;
        esac
        echo "$device_id"
    done
}

# Stable identity from sysfs: vendor:product:serial (or empty if unavailable).
usb_device_fingerprint() {
    local bus_id="$1"
    local base="$USB_SYSFS_DEVICES/$bus_id"
    local vendor product serial

    [[ -d "$base" ]] || return 0

    vendor="$(tr -d '[:space:]' <"$base/idVendor" 2>/dev/null || true)"
    product="$(tr -d '[:space:]' <"$base/idProduct" 2>/dev/null || true)"
    serial="$(tr -d '[:space:]' <"$base/serial" 2>/dev/null || true)"

    if [[ -z "$vendor" || -z "$product" ]]; then
        return 0
    fi

    echo "${vendor}:${product}:${serial}"
}

device_configured_identity() {
    local device_id="$1"
    jq -r --arg id "$device_id" '.devices[] | select(.id == $id) | .identity // empty' <<<"$CONFIG_JSON"
}

device_set_identity() {
    local device_id="$1"
    local identity="$2"
    [[ -n "$identity" ]] || return 0
    local updated
    updated="$(jq --arg id "$device_id" --arg identity "$identity" \
        '(.devices[] | select(.id == $id)) |= . + {identity: $identity}' <<<"$CONFIG_JSON")"
    save_config "$updated"
}

# Bus number for hub id "usb2" → 2, or for port "2-1.3" → 2.
usb_bus_number() {
    local bus_id="$1"
    if [[ "$bus_id" =~ ^usb([0-9]+)$ ]]; then
        echo "${BASH_REMATCH[1]}"
        return 0
    fi
    if [[ "$bus_id" =~ ^([0-9]+)- ]]; then
        echo "${BASH_REMATCH[1]}"
        return 0
    fi
    return 1
}

# True if discovered id is represented by a configured device (same id / fingerprint / hub port).
usb_discovered_is_configured() {
    local discovered_id="$1"
    local configured_id configured_fp discovered_fp configured_bus discovered_bus

    while IFS= read -r configured_id; do
        [[ -n "$configured_id" ]] || continue

        if [[ "$discovered_id" == "$configured_id" ]]; then
            return 0
        fi

        configured_fp="$(device_configured_identity "$configured_id")"
        if [[ -z "$configured_fp" ]]; then
            configured_fp="$(usb_device_fingerprint "$configured_id")"
        fi
        discovered_fp="$(usb_device_fingerprint "$discovered_id")"
        if [[ -n "$configured_fp" && -n "$discovered_fp" && "$configured_fp" == "$discovered_fp" ]]; then
            return 0
        fi

        # Configured hub "usb2" covers ports "2-1", "2-1.3", ...
        if [[ "$configured_id" =~ ^usb([0-9]+)$ ]]; then
            configured_bus="${BASH_REMATCH[1]}"
            if discovered_bus="$(usb_bus_number "$discovered_id")" && [[ "$discovered_bus" == "$configured_bus" ]]; then
                return 0
            fi
        fi
    done < <(configured_device_ids)

    return 1
}

usb_list_all_device_ids() {
    local -A seen=()
    local device_id

    while IFS= read -r device_id; do
        [[ -n "$device_id" ]] || continue
        seen["$device_id"]=1
        echo "$device_id"
    done < <(configured_device_ids)

    while IFS= read -r device_id; do
        [[ -n "$device_id" ]] || continue
        [[ -n "${seen[$device_id]:-}" ]] && continue
        if usb_discovered_is_configured "$device_id"; then
            continue
        fi
        echo "$device_id"
    done < <(usb_list_discovered)
}

usb_capture_identity_if_needed() {
    local bus_id="$1"
    local existing fp
    [[ -n "$(device_by_id "$bus_id")" ]] || return 0
    existing="$(device_configured_identity "$bus_id")"
    [[ -n "$existing" ]] && return 0
    fp="$(usb_device_fingerprint "$bus_id")"
    [[ -n "$fp" ]] || return 0
    device_set_identity "$bus_id" "$fp"
}

usb_wakeup() {
    local bus_id="$1"
    local pool="$2"

    log_info ""
    log_info "Powering up device $bus_id..."

    if ! usb_is_bound "$bus_id"; then
        if ! echo "$bus_id" | tee "$USB_SYSFS_DRIVER/bind" >/dev/null; then
            log_error "Failed to bind USB device $bus_id."
            return 1
        fi
        log_info "Waiting to spin-up..."
        sleep 15
        log_info "Device bound."
    else
        log_info "Device $bus_id already bound, skipping."
    fi

    usb_capture_identity_if_needed "$bus_id"

    if ! zfs_pool_import "$pool"; then
        log_error "Failed to import pool $pool."
        return 1
    fi

    if ! zfs_mount_all; then
        log_error "Failed to mount datasets for pool $pool."
        return 1
    fi

    log_info "Device $bus_id is now online and ready."
}

usb_unbind() {
    local bus_id="$1"

    log_info "Unbinding USB device $bus_id..."
    echo "$bus_id" | tee "$USB_SYSFS_DRIVER/unbind" >/dev/null
    log_info "Device $bus_id is now safely unbound."
}

usb_standby() {
    local bus_id="$1"
    local pool="$2"
    local auto_umount="${3:-true}"

    log_info ""
    log_info "Shutting down device $bus_id..."

    local export_result=0
    if zfs_pool_imported "$pool"; then
        zfs_ensure_pool_exported "$pool" "$auto_umount"
        export_result=$?
        if [[ $export_result -eq 2 ]]; then
            log_error "Pool $pool has mounted datasets. Unmount and export before sleep."
            return 1
        fi
        if [[ $export_result -ne 0 ]]; then
            log_error "Failed to export pool $pool. Aborting unbind!"
            return 1
        fi
    fi

    if zfs_pool_imported "$pool"; then
        log_error "Pool $pool is still imported. Aborting unbind!"
        return 1
    fi

    usb_unbind "$bus_id"
    return 0
}
