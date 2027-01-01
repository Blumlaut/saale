#!/bin/sh
# The version the next release gets.
#
# A release is named after its ISO week and counts up inside it:
# 2027.1.0, 2027.1.1, then 2027.2.0 the next week. The patch counter resets
# every week, so a version never grows past the week plus one digit.
#
#   sh scripts/release-version.sh              # this week, in UTC
#   sh scripts/release-version.sh 2027-W01     # a week of your choosing
#
# Reads this checkout's tags, so `git fetch --tags` first.
set -eu

week="$(printf '%s' "${1:-$(date -u +%G-%V)}" | tr '-' '.' | sed 's/^\([0-9]*\)\.\([Ww]\)/\1./')"
# Unpadded: a leading zero is not valid semver, so `pnpm version` refuses it.
year="${week%%.*}"
num="${week#*.}"
case "$num" in
  0[1-9]) num="${num#0}" ;;
esac
prefix="$year.$num"

# Every `.N` tag this week holds; the next release is one past the highest.
highest=-1
while IFS= read -r tag; do
  [ -n "$tag" ] || continue
  patch="${tag#"$prefix"}"
  patch="${patch#.}"
  case "$patch" in '' | *[!0-9]*) continue ;; esac
  [ "$patch" -gt "$highest" ] && highest="$patch"
done <<EOF
$(git tag -l "$prefix" "$prefix.*")
EOF

printf '%s.%s\n' "$prefix" "$((highest + 1))"
