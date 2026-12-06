#!/usr/bin/env bash

# dialog wrappers. Exit codes: 0=OK, 1=Cancel/No, 255=ESC → treat as cancel (return 1).
# With --stdout: dialog draws on stderr, result on stdout (do not redirect stderr).

DIALOG_BACKTITLE="nas-sync — USB Backup Manager"
DIALOG_RESULT=""

dlg_menu() {
    local title="$1"
    local text="$2"
    shift 2
    local choice status
    choice="$(dialog --backtitle "$DIALOG_BACKTITLE" --clear --stdout \
        --ok-label "Select" --cancel-label "Back" \
        --menu "$title"$'\n'"$text" 0 0 0 "$@")"
    status=$?
    DIALOG_RESULT="$choice"
    [[ $status -eq 0 ]]
}

dlg_msgbox() {
    local title="$1"
    local text="$2"
    dialog --backtitle "$DIALOG_BACKTITLE" --clear --title "$title" --msgbox "$text" 0 0
}

dlg_textbox_from_text() {
    local title="$1"
    local text="$2"
    local tmp
    tmp="$(mktemp)"
    printf '%s\n' "$text" >"$tmp"
    dialog --backtitle "$DIALOG_BACKTITLE" --clear --title "$title" --textbox "$tmp" 0 0
    rm -f "$tmp"
}

dlg_yesno() {
    local text="$1"
    dialog --backtitle "$DIALOG_BACKTITLE" --clear --yesno "$text" 0 0
    [[ $? -eq 0 ]]
}

dlg_inputbox() {
    local title="$1"
    local prompt="$2"
    local default="${3:-}"
    local value status
    value="$(dialog --backtitle "$DIALOG_BACKTITLE" --clear --stdout \
        --ok-label "OK" --cancel-label "Cancel" \
        --inputbox "$title"$'\n'"$prompt" 0 0 "$default")"
    status=$?
    DIALOG_RESULT="$value"
    [[ $status -eq 0 ]]
}

dlg_passwordbox() {
    local title="$1"
    local prompt="$2"
    local value status
    value="$(dialog --backtitle "$DIALOG_BACKTITLE" --clear --stdout \
        --ok-label "OK" --cancel-label "Cancel" \
        --insecure --passwordbox "$title"$'\n'"$prompt" 0 0)"
    status=$?
    DIALOG_RESULT="$value"
    [[ $status -eq 0 ]]
}

# Form: pairs of "Label" "default". Result = newline-separated values in DIALOG_RESULT.
dlg_form() {
    local title="$1"
    shift
    local -a form_args=()
    local row=1
    local label default value status

    while [[ $# -ge 2 ]]; do
        label="$1"
        default="$2"
        shift 2
        form_args+=("$label:" "$row" 1 "$default" "$row" 22 40 0)
        row=$((row + 1))
    done

    value="$(dialog --backtitle "$DIALOG_BACKTITLE" --clear --stdout \
        --ok-label "OK" --cancel-label "Cancel" \
        --form "$title" 0 0 0 "${form_args[@]}")"
    status=$?
    DIALOG_RESULT="$value"
    [[ $status -eq 0 ]]
}

dlg_checklist() {
    local title="$1"
    local text="$2"
    shift 2
    local choice status
    choice="$(dialog --backtitle "$DIALOG_BACKTITLE" --clear --stdout \
        --ok-label "OK" --cancel-label "Cancel" \
        --checklist "$title"$'\n'"$text" 0 0 0 "$@")"
    status=$?
    DIALOG_RESULT="$choice"
    [[ $status -eq 0 ]]
}
