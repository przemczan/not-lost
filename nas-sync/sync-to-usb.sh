#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

require_core_deps
load_config
source_libs

DEVICE_ID="${NAS_SYNC_DEVICE_ID:-usb2}"

dry_run=false
snapshot=false
force_yes=false
task_id=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) dry_run=true; shift ;;
        --yes) force_yes=true; shift ;;
        --snapshot) snapshot=true; shift ;;
        --device)
            DEVICE_ID="${2:-$DEVICE_ID}"
            shift 2
            ;;
        --task)
            task_id="${2:-}"
            shift 2
            ;;
        --help|-h)
            echo "Usage: $0 [--dry-run] [--yes] [--snapshot] [--device DEVICE_ID] [--task TASK_ID]"
            echo ""
            echo "Runs all enabled sync tasks for the configured device, or a single task"
            echo "(any status) when --task is given. --task infers --device from the task."
            echo "Config: $CONFIG_FILE"
            exit 0
            ;;
        *)
            log_error "Unknown argument: $1"
            exit 1
            ;;
    esac
done

task_json=""
if [[ -n "$task_id" ]]; then
    task_json="$(task_by_id "$task_id")"
    if [[ -z "$task_json" ]]; then
        log_error "Task not found: $task_id"
        exit 1
    fi
    DEVICE_ID="$(jq -r '.device_id' <<<"$task_json")"
fi

if [[ -z "$(device_by_id "$DEVICE_ID")" ]]; then
    log_error "Device not found in config: $DEVICE_ID"
    exit 1
fi

if [[ -n "$task_json" && "$(jq -r '.enabled' <<<"$task_json")" != "true" ]]; then
    log_info "Task $task_id is disabled, skipping."
    exit 0
fi

POOL="$(device_pool "$DEVICE_ID")"

d="$(date +"%FT%R:%S")"
log_header "Starting external backup [$d]"

if [[ "$dry_run" == true ]]; then
    log_info "=== Dry run mode is enabled ==="
else
    if [[ "$force_yes" == false ]]; then
        read -r -p "Are you sure you want to proceed? (y/n): " response
        if ! [[ "$response" =~ ^[Yy]$ ]]; then
            exit 0
        fi
    fi
fi

# Before clearing the shared mount point: another sync may be using it.
if ! sync_lock; then
    exit 1
fi

mount_path="$(config_mount_path)"
if ! sync_ensure_mount_clear "$mount_path"; then
    exit 1
fi

if ! usb_wakeup "$DEVICE_ID" "$POOL"; then
    log_error "Failed to wake device $DEVICE_ID."
    exit 1
fi

task_ids=()
if [[ -n "$task_id" ]]; then
    task_ids=("$task_id")
else
    while IFS= read -r enabled_task_json; do
        [[ -n "$enabled_task_json" ]] || continue
        task_ids+=("$(jq -r '.id' <<<"$enabled_task_json")")
    done < <(enabled_tasks_for_device "$DEVICE_ID")
fi

if [[ ${#task_ids[@]} -eq 0 ]]; then
    log_error "No enabled sync tasks for device $DEVICE_ID"
    exit 1
fi

export SYNC_DRY_RUN="$dry_run"
export SYNC_SNAPSHOT="$snapshot"
export SYNC_SLEEP_AFTER=true

sync_status=0
sync_run_tasks "$DEVICE_ID" "${task_ids[@]}" || sync_status=$?

log_info ""
log_info "=== Finished at $(date +"%FT%R:%S") ==="
exit $sync_status
