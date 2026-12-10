#!/usr/bin/env bash
# Emit one picker row per running pi that lives in a tmux pane.
#
# pi self-reports its status: the tmux-pi-hatch extension writes one file per
# process on every state change (see extensions/pi-hatch.ts). We read those
# files and pair each pid with the tmux pane it occupies. So this needs no
# `pane_current_command` scan — on macOS a pane reports its parent shell there,
# never the `pi` child running inside it.
#
# Identity is the pi process, not the tmux session. Joining pid -> tty -> pane
# is what lets several pis in one project (same cwd, same session, different
# windows) each get a row of their own.
#
#   Row: rank \t pane_id \t pid \t kind \t icon \t age \t loc \t path
#   rank/pane_id/pid/kind are hidden from the display via fzf's --with-nth.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=helpers.sh
. "$DIR/helpers.sh"

# state_recs
# One record per live-looking pi. A record is only as trustworthy as the pid in
# it, so render() drops any pid that is gone or that now belongs to a different
# program: a pi killed with SIGKILL never removes its file, and its pid may since
# have been recycled.
#
#   Rec: pid \t status \t session-id \t cwd \t seen-at \t
state_recs() {
  local files
  files=("$(pi_hatch_state_dir)"/*.json)
  [ -f "${files[0]}" ] || return 1
  jq -r '[.pid, .status, .sessionId, .cwd,
      (if .updatedAt then (.updatedAt / 1000 | floor) else "" end)] | @tsv' \
    "${files[@]}" 2>/dev/null
}

# render <recs>
# Tagged streams into one awk: pid->tty and tty->pane joins, then the agents.
#
# The pid's command line has to mention the pi command. `ps -o comm=` is no use
# here: it is truncated to 15 characters on Linux and reports `node` for a pi
# launched through a shebang, while the argv keeps the pi path either way.
render() {
  local pi_cmd
  pi_cmd="$(get_tmux_option @pi_command 'pi')"
  pi_cmd="${pi_cmd%% *}"
  pi_cmd="${pi_cmd##*/}"

  {
    ps -o pid=,tty=,args= -p "$(printf '%s\n' "$1" | cut -f1 | paste -sd, -)" 2>/dev/null |
      awk '{ pid = $1; tty = $2; $1 = ""; $2 = ""; sub(/^[ \t]+/, ""); print "P\t" pid "\t" tty "\t" $0 }'
    tmux list-panes -a -F $'T\t#{pane_tty}\t#{pane_id}\t#{session_name}\t#{session_name}:#{window_index}.#{pane_index}' 2>/dev/null
    printf '%s\n' "$1" | sed $'s/^/A\t/'
  } | awk -F'\t' -v now="$(date +%s)" -v home="$HOME" -v cmd="$pi_cmd" \
    -v prefix="$(get_tmux_option @pi_session_prefix 'pi-')" '
    $1 == "P" {
      if ($4 !~ ("(^|/)" cmd "($| )")) next   # pid recycled by another program
      tty_of[$2] = $3
      alive[$2] = 1
      next
    }
    $1 == "T" { sub(/^\/dev\//, "", $2); pane[$2] = $3; sess[$2] = $4; loc[$2] = $5; next }
    $1 == "A" && $2 != "" {
      if (!($2 in alive)) next

      tty = tty_of[$2]
      if (tty == "" || !(tty in pane)) next   # this pi is not running inside tmux

      if      ($3 == "waiting") { icon = "\033[33m●\033[0m waiting"; rank = 0 }  # yellow - needs input
      else if ($3 == "idle")    { icon = "\033[32m●\033[0m idle   "; rank = 1 }  # green  - done, your turn
      else if ($3 == "busy")    { icon = "\033[31m●\033[0m working"; rank = 3 }  # red    - busy, leave it
      else                      { icon = "\033[90m●\033[0m   ?    "; rank = 2 }  # grey   - unrecognised status

      secs = ($6 != "") ? now - $6 : 1e12   # unknown activity sorts last
      mins = int(secs / 60)
      if      ($6 == "")    age = "-"
      else if (mins < 60)   age = mins "m"
      else if (mins < 2880) age = int(mins / 60) "h"
      else                  age = int(mins / 1440) "d"
      kind = (index(sess[tty], prefix) == 1) ? "dedicated" : "loose"

      path = $5
      if (index(path, home) == 1) path = "~" substr(path, length(home) + 1)

      printf "%d\t%d\t%s\t%s\t%s\t%s\t%5s\t%s\t%s\n",
        secs, rank, pane[tty], $2, kind, icon, age, loc[tty], path
    }
  ' | sort -t$'\t' $sort_keys | cut -f2-
  # The age column mixes units ("5m", "3h", "2d"), so the sort runs on a leading
  # seconds column, cut off once it has served.
}

# status: rank asc (what needs you floats up), then age asc so whatever just went
# idle sits at the top of its group. recent: age asc alone.
if [ "$(get_tmux_option @pi_sort 'status')" = recent ]; then
  sort_keys='-k1,1n'
else
  sort_keys='-k2,2n -k1,1n'
fi

recs="$(state_recs)" || exit 0
out="$(render "$recs")" || exit 0
[ -n "$out" ] && printf '%s\n' "$out"
exit 0
