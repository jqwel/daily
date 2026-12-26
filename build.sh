#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

# 手动入口默认全量。排队与发布由 daily 统一管理。
build=(cargo run --release --locked -p daily -- build)
mode=
for arg in "$@"; do
    case "$arg" in
        --full|--incremental)
            if [[ -n "$mode" && "$mode" != "$arg" ]]; then
                echo "不能同时指定 --full 和 --incremental" >&2
                exit 2
            fi
            mode=$arg
            ;;
        *) build+=("$arg") ;;
    esac
done

if [[ "$mode" != --incremental ]]; then
    build+=(--full)
fi
exec "${build[@]}"
