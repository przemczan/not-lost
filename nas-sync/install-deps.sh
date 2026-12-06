#!/usr/bin/env bash
set -euo pipefail

install_pkg() {
    local pkg="$1"

    if command -v "$pkg" >/dev/null 2>&1; then
        echo "$pkg already installed: $(command -v "$pkg")"
        return 0
    fi

    if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update
        sudo apt-get install -y "$pkg"
        return 0
    fi

    if command -v apk >/dev/null 2>&1; then
        sudo apk add "$pkg"
        return 0
    fi

    if command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --noconfirm "$pkg"
        return 0
    fi

    if command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y "$pkg"
        return 0
    fi

    echo "Could not detect package manager. Install $pkg manually:"
    echo "  Debian/Ubuntu/Proxmox: sudo apt-get install $pkg"
    echo "  Alpine:                sudo apk add $pkg"
    return 1
}

main() {
    install_pkg jq
    install_pkg dialog
    echo ""
    echo "Dependencies ready."
    command -v jq
    command -v dialog
}

main "$@"
