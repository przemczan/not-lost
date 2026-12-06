#!/usr/bin/env bash

nc_read_key() {
    local key rest char
    IFS= read -rsn1 key || return 1

    case "$key" in
        $'\n'|$'\r')
            printf 'enter'
            return 0
            ;;
        $'\x7f'|$'\x08')
            printf 'backspace'
            return 0
            ;;
        $'\t')
            printf 'tab'
            return 0
            ;;
        $'\x1b')
            rest=""
            while IFS= read -rsn1 -t 0.02 char; do
                rest+="$char"
                [[ "$char" == '~' || ${#rest} -ge 6 ]] && break
            done

            case "$rest" in
                '[A') printf 'up'; return 0 ;;
                '[B') printf 'down'; return 0 ;;
                '[C') printf 'right'; return 0 ;;
                '[D') printf 'left'; return 0 ;;
                '[21~') printf 'f10'; return 0 ;;
                '[23~') printf 'f11'; return 0 ;;
                '[24~') printf 'f12'; return 0 ;;
                'OP') printf 'f1'; return 0 ;;
                'OQ') printf 'f2'; return 0 ;;
                'OR') printf 'f3'; return 0 ;;
                'OS') printf 'f4'; return 0 ;;
            esac
            printf 'esc'
            return 0
            ;;
    esac

    case "${key,,}" in
        q) printf 'quit'; return 0 ;;
    esac

    printf '%s' "$key"
}
