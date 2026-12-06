#!/usr/bin/env bash

# shellcheck source=lib/nc-screen.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nc-screen.sh"
# shellcheck source=lib/nc-keys.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nc-keys.sh"

NC_MENU_RESULT=""

nc_content_top() {
    echo 2
}

nc_content_height() {
    echo $((NC_ROWS - 4))
}

nc_left_panel_width() {
    echo $((NC_COLS * 42 / 100))
}

nc_right_panel_left() {
    echo $((NC_COLS * 42 / 100))
}

nc_right_panel_width() {
    echo $((NC_COLS - $(nc_right_panel_left)))
}

nc_draw_menu_panel() {
    local -n _items=$1
    local selected="$2"
    local scroll="$3"
    local top="$4"
    local left="$5"
    local height="$6"
    local width="$7"
    local title="$8"

    local inner_height=$((height - 2))
    local inner_width=$((width - 2))
    local viewport=$((inner_height - 1))
    local row idx item_row marker line

    nc_draw_panel_border "$top" "$left" "$height" "$width" "$title"
    nc_fill_panel_bg "$top" "$left" "$height" "$width"

    if [[ ${#_items[@]} -eq 0 ]]; then
        nc_put_line $((top + 2)) $((left + 2)) "$inner_width" "(empty)"
        printf '0'
        return
    fi

    if (( selected >= scroll + viewport )); then
        scroll=$((selected - viewport + 1))
    elif (( selected < scroll )); then
        scroll=$selected
    fi

    for ((row = 0; row < viewport; row++)); do
        idx=$((scroll + row))
        if (( idx >= ${#_items[@]} )); then
            break
        fi
        item_row=$((top + 1 + row))
        marker='  '
        line="${_items[$idx]}"
        if (( idx == selected )); then
            marker='► '
            nc_at "$item_row" $((left + 1))
            nc_reverse_on
            printf '%-*s' "$inner_width" "${marker}${line}"
            nc_reverse_off
        else
            nc_put_line "$item_row" $((left + 1)) "$inner_width" "${marker}${line}"
        fi
    done

    if [[ ${#_items[@]} -gt viewport ]]; then
        nc_dim_on
        nc_put_line $((top + height - 1)) $((left + 2)) "$inner_width" "[$((scroll + 1))-${idx} of ${#_items[@]}]"
        nc_dim_off
    fi

    printf '%s' "$scroll"
}

nc_draw_info_panel() {
    local -n _lines=$1
    local top="$2"
    local left="$3"
    local height="$4"
    local width="$5"
    local title="$6"

    local inner_width=$((width - 2))
    local viewport=$((height - 3))
    local row

    nc_draw_panel_border "$top" "$left" "$height" "$width" "$title"
    nc_fill_panel_bg "$top" "$left" "$height" "$width"

    for ((row = 0; row < viewport; row++)); do
        if (( row >= ${#_lines[@]} )); then
            break
        fi
        nc_put_line $((top + 1 + row)) $((left + 2)) "$inner_width" "${_lines[$row]}"
    done
}

nc_menu_screen() {
    local screen_title="$1"
    local left_title="$2"
    local right_title="$3"
    local footer_text="$4"
    local -n menu_items=$5
    local -n info_lines=$6

    local selected=0
    local scroll=0
    local top height left_w right_l right_w key new_scroll

    top="$(nc_content_top)"
    height="$(nc_content_height)"
    left_w="$(nc_left_panel_width)"
    right_l="$(nc_right_panel_left)"
    right_w="$(nc_right_panel_width)"

    while true; do
        nc_clear
        nc_draw_title_bar "$screen_title"
        nc_draw_separator 1

        new_scroll="$(nc_draw_menu_panel menu_items "$selected" "$scroll" "$top" 0 "$height" "$left_w" "$left_title")"
        scroll="$new_scroll"
        nc_draw_info_panel info_lines "$top" "$right_l" "$height" "$right_w" "$right_title"
        nc_draw_footer "$footer_text"

        key="$(nc_read_key)"

        case "$key" in
            up)
                if (( selected > 0 )); then
                    ((selected--))
                fi
                ;;
            down)
                if (( selected < ${#menu_items[@]} - 1 )); then
                    ((selected++))
                fi
                ;;
            enter)
                NC_MENU_RESULT="$selected"
                return 0
                ;;
            esc)
                NC_MENU_RESULT=""
                return 1
                ;;
            quit)
                NC_MENU_RESULT="quit"
                return 2
                ;;
        esac
    done
}

nc_prompt_box() {
    local title="$1"
    local -n field_labels=$2
    local -n field_defaults=$3
    local -n field_passwords=$4
    local -a values=()
    local box_width=56
    local box_height=$(( ${#field_labels[@]} * 2 + 6 ))
    local box_top=$(( (NC_ROWS - box_height) / 2 ))
    local box_left=$(( (NC_COLS - box_width) / 2 ))
    local row idx key input char label default is_password

    for ((idx = 0; idx < ${#field_labels[@]}; idx++)); do
        values+=("${field_defaults[$idx]:-}")
    done

    idx=0
    while true; do
        nc_clear
        nc_draw_title_bar "nas-sync" "$title"
        nc_draw_separator 1
        nc_draw_panel_border "$box_top" "$box_left" "$box_height" "$box_width" "$title"

        for ((row = 0; row < ${#field_labels[@]}; row++)); do
            label="${field_labels[$row]}"
            is_password="${field_passwords[$row]:-false}"
            nc_put_line $((box_top + 2 + row * 2)) $((box_left + 2)) $((box_width - 4)) "$label"
            if [[ "$is_password" == "true" ]]; then
                local masked
                masked="$(printf '%*s' "${#values[$row]}" '' | tr ' ' '*')"
                nc_put_line $((box_top + 3 + row * 2)) $((box_left + 2)) $((box_width - 4)) ": ${masked}"
            else
                nc_put_line $((box_top + 3 + row * 2)) $((box_left + 2)) $((box_width - 4)) ": ${values[$row]}"
            fi
            if (( row == idx )); then
                nc_at $((box_top + 3 + row * 2)) $((box_left + 4 + ${#values[$row]}))
                nc_reverse_on
                printf ' '
                nc_reverse_off
            fi
        done

        nc_draw_footer "Enter Next/Esc Cancel  Tab Field  Type to edit"

        key="$(nc_read_key)"
        case "$key" in
            esc)
                return 1
                ;;
            enter)
                if (( idx < ${#field_labels[@]} - 1 )); then
                    ((idx++))
                else
                    local i
                    for ((i = 0; i < ${#values[@]}; i++)); do
                        if [[ -z "${values[$i]}" ]]; then
                            return 1
                        fi
                    done
                    local out=""
                    for ((i = 0; i < ${#values[@]}; i++)); do
                        out+="${values[$i]}"$'\n'
                    done
                    printf '%s' "$out"
                    return 0
                fi
                ;;
            backspace)
                if [[ -n "${values[$idx]}" ]]; then
                    values[$idx]="${values[$idx]%?}"
                fi
                ;;
            up|down|tab)
                if [[ "$key" == "up" ]] && (( idx > 0 )); then
                    ((idx--))
                elif [[ "$key" == "down" || "$key" == "tab" ]] && (( idx < ${#field_labels[@]} - 1 )); then
                    ((idx++))
                fi
                ;;
            *)
                if [[ ${#key} -eq 1 ]]; then
                    values[$idx]+="$key"
                fi
                ;;
        esac
    done
}

nc_simple_prompt() {
    local label="$1"
    local default="${2:-}"
    local password="${3:-false}"
    local -a labels defaults passwords
    labels=("$label")
    defaults=("$default")
    passwords=("$password")
    nc_prompt_box "$label" labels defaults passwords
}

nc_confirm_box() {
    local message="$1"
    local -a items=("Yes" "No")
    local -a info=("$message" "" "Select Yes or No. Esc to cancel.")
    local idx

    if nc_menu_screen "Confirm" "Action" "Question" "Enter Select  Esc Cancel" items info; then
        idx="$NC_MENU_RESULT"
        [[ "${items[$idx]}" == "Yes" ]]
        return
    fi
    return 1
}

nc_scroll_view() {
    local title="$1"
    local content="$2"
    local -a lines=()
    local scroll=0
    local top height viewport key row

    while IFS= read -r line; do
        lines+=("$line")
    done <<<"$content"

    top="$(nc_content_top)"
    height="$(nc_content_height)"
    viewport=$((height - 2))

    while true; do
        nc_clear
        nc_draw_title_bar "nas-sync" "$title"
        nc_draw_separator 1
        nc_draw_panel_border "$top" 0 "$height" "$NC_COLS" "$title"

        for ((row = 0; row < viewport; row++)); do
            local idx=$((scroll + row))
            if (( idx >= ${#lines[@]} )); then
                break
            fi
            nc_put_line $((top + 1 + row)) 2 $((NC_COLS - 4)) "${lines[$idx]}"
        done

        nc_draw_footer "↑↓ Scroll  Esc Back  (${#lines[@]} lines)"

        key="$(nc_read_key)"
        case "$key" in
            up)
                if (( scroll > 0 )); then
                    ((scroll--))
                fi
                ;;
            down)
                if (( scroll < ${#lines[@]} - viewport )); then
                    ((scroll++))
                fi
                ;;
            esc|enter|quit)
                return 0
                ;;
        esac
    done
}

nc_message_box() {
    local title="$1"
    local message="$2"
    local -a items=("OK")
    local -a info=("$message")
    nc_menu_screen "$title" "Message" "Details" "Enter OK  Esc Back" items info >/dev/null
}
