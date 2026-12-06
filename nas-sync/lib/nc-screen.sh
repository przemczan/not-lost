#!/usr/bin/env bash

NC_ROWS=24
NC_COLS=80
NC_ESC=255

nc_init() {
    NC_ROWS="$(tput lines)"
    NC_COLS="$(tput cols)"
    if [[ "$NC_ROWS" -lt 20 || "$NC_COLS" -lt 60 ]]; then
        echo "Terminal too small. Need at least 60x20."
        exit 1
    fi
    tput civis
    tput smcup
    trap 'nc_cleanup' EXIT INT TERM
}

nc_cleanup() {
    tput cnorm
    tput rmcup
}

nc_clear() {
    tput clear
    tput cup 0 0
}

nc_at() {
    tput cup "$1" "$2"
}

nc_put() {
    printf '%s' "$1"
}

nc_put_line() {
    local row="$1"
    local col="$2"
    local width="$3"
    local text="$4"
    local clipped
    clipped="$(printf '%s' "$text" | head -c "$width")"
    nc_at "$row" "$col"
    printf '%-*s' "$width" "$clipped"
}

nc_reverse_on() {
    tput rev
}

nc_reverse_off() {
    tput sgr0
}

nc_bold_on() {
    tput bold
}

nc_bold_off() {
    tput sgr0
}

nc_dim_on() {
    tput dim
}

nc_dim_off() {
    tput sgr0
}

nc_draw_title_bar() {
    local title="$1"
    local subtitle="${2:-}"
    local bar_width=$((NC_COLS - 2))

    nc_at 0 0
    nc_bold_on
    printf ' %-*s ' "$bar_width" "$title"
    nc_bold_off

    if [[ -n "$subtitle" ]]; then
        local sub_len=${#subtitle}
        if [[ $sub_len -lt $((NC_COLS - 4)) ]]; then
            nc_at 0 $((NC_COLS - sub_len - 2))
            nc_dim_on
            printf ' %s ' "$subtitle"
            nc_dim_off
        fi
    fi
}

nc_draw_separator() {
    local row="$1"
    nc_at "$row" 0
    printf '%*s' "$NC_COLS" '' | tr ' ' '─'
}

nc_draw_footer() {
    local text="$1"
    local row=$((NC_ROWS - 1))
    nc_draw_separator "$((NC_ROWS - 2))"
    nc_at "$row" 0
    nc_dim_on
    printf ' %-*s ' "$((NC_COLS - 2))" "$text"
    nc_dim_off
}

nc_draw_panel_border() {
    local top="$1"
    local left="$2"
    local height="$3"
    local width="$4"
    local title="$5"
    local bottom=$((top + height - 1))
    local right=$((left + width - 1))
    local inner_width=$((width - 2))
    local row

    nc_at "$top" "$left"
    printf '┌'
    if [[ -n "$title" && ${#title} -lt $((inner_width - 2)) ]]; then
        printf ' %s ' "$title"
        local used=$(( ${#title} + 4 ))
        printf '%*s' "$((inner_width - used))" '' | tr ' ' '─'
    else
        printf '%*s' "$inner_width" '' | tr ' ' '─'
    fi
    printf '┐'

    for ((row = top + 1; row < bottom; row++)); do
        nc_at "$row" "$left"
        printf '│'
        nc_at "$row" "$right"
        printf '│'
    done

    nc_at "$bottom" "$left"
    printf '└'
    printf '%*s' "$inner_width" '' | tr ' ' '─'
    printf '┘'
}

nc_fill_panel_bg() {
    local top="$1"
    local left="$2"
    local height="$3"
    local width="$4"
    local row
    local inner_width=$((width - 2))

    for ((row = top + 1; row < top + height - 1; row++)); do
        nc_put_line "$row" $((left + 1)) "$inner_width" ""
    done
}
