#!/usr/bin/env bash
set -euo pipefail

fail() { echo "squash-init: $*" >&2; exit 1; }

if [[ $# == 1 && ( $1 == -h || $1 == --help ) ]]; then
    cat <<'HELP'
用法
  ./squash-init.sh          先增量构建，再合并，不再询问
  ./squash-init.sh --compression 6   指定 Git 打包压缩等级，默认 9，范围 0 到 9
  ./squash-init.sh -h       显示帮助，也可用 --help

脚本先运行 ./build.sh --incremental 和 daily check-size。构建失败或单文件超过 30 MB 时停止，不暂存改动，也不改写历史。
构建成功后，沿当前分支的第一父链找到并保留根提交，将其余提交合成一条，提交信息为「。」。
合并范围覆盖整个仓库，包括已暂存和未暂存的修改、删除，以及未被忽略的新文件。
同一文件以工作区的最新内容为准。

有待推送的提交时，先检查本地推送目标的位图，缺失时自动刷新并复核。
随后在本地试打包，显示预计上传量和供手动执行的推送命令。全程不联网、不自动推送。
压缩等级仅对本次命令生效。0 不压缩，9 最慢，Git 仍可复用已压缩的对象。
此操作会改写当前本地分支的历史，包括已推送的提交。
HELP
    exit 0
fi
if [[ $# != 0 && ! ( $# == 2 && $1 == --compression && $2 == [0-9] ) ]]; then
    fail "参数无效，请运行 ./squash-init.sh -h 查看用法。"
fi

root=$(git rev-parse --show-toplevel)
cd -- "$root"
branch=$(git symbolic-ref -q HEAD) || fail "请先切换到本地分支。"
head=$(git rev-parse --verify "$branch^{commit}") || fail "当前分支还没有提交。"
[[ $(git rev-parse --is-shallow-repository) == false ]] || fail "浅克隆无法确认根提交。"

git_dir=$(git rev-parse --git-dir)
for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer BISECT_START; do
    [[ ! -e "$git_dir/$state" ]] || fail "请先结束进行中的 Git 操作（$state）。"
done
[[ -z $(git ls-files --unmerged) ]] || fail "请先解决合并冲突。"

# 只沿当前分支的第一父链找根，避免选到合入分支的根提交。
first=$(git rev-list --first-parent --max-parents=0 "$head")
git status --short --branch
./build.sh --incremental
cargo run --quiet --release --locked -p daily -- check-size
[[ $(git symbolic-ref -q HEAD) == "$branch" && $(git rev-parse HEAD) == "$head" ]] ||
    fail "构建期间分支或提交发生变化，已停止。"

git add -u
git ls-files --others --exclude-standard -z | git update-index --add -z --stdin
tree=$(git write-tree)

if [[ $tree == "$(git rev-parse "$head^{tree}")" ]] &&
    [[ $head == "$first" || $(git log -1 --format='%P %B' "$head") == "$first 。" ]]; then
    echo "没有需要合并的提交或改动。"
else
    # 先创建提交，再核对分支及旧指针，避免失败时把分支留在根提交。
    new=$(git commit-tree "$tree" -p "$first" -m '。')
    [[ $(git symbolic-ref -q HEAD) == "$branch" ]] || fail "当前分支已切换，已停止。"
    git update-ref -m 'squash-init: 。' "$branch" "$new" "$head"
    echo "已保留根提交 $first，分支从 $head 更新到 $new。"
    git status --short --branch
fi

# 仅测量已提交的快照。推送目标缺失或试打包失败时不影响已完成的合并。
cargo run --quiet --release --locked -p daily -- push-preview --refresh-bitmaps "$@" ||
    echo "无法估算 push 上传量，请检查上面的 Git 提示。" >&2
