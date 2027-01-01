#!/bin/sh
# The version the next release gets: yyyy.mm.rr, the month padded and the
# release counting up inside it: 2027.01.0, 2027.01.1, then 2027.02.0 in
# February. The counter resets every month, so a version never grows past
# the month plus one digit.
#
#   sh scripts/release-version.sh              # this month, in UTC
#   sh scripts/release-version.sh 2027-01      # a month of your choosing
#
# Reads this checkout's tags, so `git fetch --tags` first.
set -eu

month="$(printf '%s' "${1:-$(date -u +%Y-%m)}" | tr '-' '.')"
# Drop a leading zero first: dash reads `09` as octal and refuses it.
mon="${month#*.}"
case "$mon" in
  0[1-9]) mon="${mon#0}" ;;
esac
prefix="${month%%.*}.$(printf '%02d' "$mon")"

# Every `.rr` tag this month holds; the next release is one past the highest.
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
