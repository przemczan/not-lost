#!/usr/bin/env bash

# Gum wrappers that treat ESC / Ctrl+C as cancel without aborting the script.

tui_choose() {
    local -a stdin_items=()
    local result
    local status

    set +e
    if [[ ! -t 0 ]]; then
        mapfile -t stdin_items
    fi

    if [[ ${#stdin_items[@]} -gt 0 ]]; then
        result="$(gum choose "$@" "${stdin_items[@]}")"
    else
        result="$(gum choose "$@")"
    fi
    status=$?
    set -e

    if [[ $status -ne 0 || -z "$result" ]]; then
        return 1
    fi
    printf '%s\n' "$result"
}

tui_input() {
    local prompt="$1"
    local default="${2:-}"
    local password="${3:-false}"
    local -a args=(--prompt "${prompt}: ")

    if [[ -n "$default" ]]; then
        args+=(--value "$default" --placeholder "$default")
    fi
    if [[ "$password" == "true" ]]; then
        args+=(--password)
    fi

    local result
    set +e
    result="$(gum input "${args[@]}")"
    local status=$?
    set -e
    if [[ $status -ne 0 ]]; then
        return 1
    fi
    printf '%s\n' "$result"
}

# Yes/No via choose so ESC reliably cancels (unlike gum confirm).
tui_confirm() {
    local default="${1:-false}"
    shift
    local text="$*"
    local choice

    if [[ "$default" == "true" ]]; then
        choice="$(tui_choose --header "$text (Esc to cancel)" "Yes" "No")" || return 1
    else
        choice="$(tui_choose --header "$text (Esc to cancel)" "No" "Yes")" || return 1
    fi

    [[ "$choice" == "Yes" ]]
}

tui_pager() {
    set +e
    gum pager
    set -e
    return 0
}

tui_pipe_pager() {
    local content
    content="$(cat)"
    if [[ -z "$content" ]]; then
        tui_info "No data to display."
        return 0
    fi
    printf '%s\n' "$content" | tui_pager
}

tui_show_table() {
    local content="$1"
    set +e
    if command -v column >/dev/null 2>&1; then
        printf '%s\n' "$content" | column -t -s',' | gum pager
    else
        printf '%s\n' "$content" | gum pager
    fi
    set -e
    return 0
}

# Prompt for multiple fields sequentially. Each arg: "Label" or "Label|default".
# Password fields: "Label|default|password"
tui_prompt_fields() {
    local spec label default password value
    for spec in "$@"; do
        label="${spec%%|*}"
        default=""
        password="false"

        if [[ "$spec" == *"|"* ]]; then
            local rest="${spec#*|}"
            if [[ "$rest" == *"|"* ]]; then
                default="${rest%%|*}"
                password="${rest#*|}"
            else
                default="$rest"
            fi
        fi

        value="$(tui_input "$label" "$default" "$password")" || return 1
        printf '%s\n' "$value"
    done
}

tui_header() {
    gum style --border double --bold "$1"
}

tui_info() {
    gum style "$1"
}

tui_warn() {
    gum style --foreground 3 "$1"
}

tui_error() {
    gum style --foreground 1 "$1"
}

tui_success() {
    gum style --foreground 2 "$1"
}

tui_choose_from_lines() {
    local header="$1"
    local lines="$2"
    if [[ -z "$lines" ]]; then
        return 1
    fi
    echo "$lines" | tui_choose --header "$header"
}
