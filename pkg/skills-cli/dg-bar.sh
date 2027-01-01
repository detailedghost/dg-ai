#!/bin/sh
set -eu

TIMEOUT_SECS=${DG_BAR_TIMEOUT:-5}
ACTION_SECS=30
MENU_CMD=${DG_BAR_MENU:-dmenu -i -l 20 -p dg}
OPEN_CMD=${DG_BAR_OPEN:-xdg-open}
TAB=$(printf '\t')

work=$(mktemp -d "${TMPDIR:-/tmp}/dg-bar.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM

state=""
detail=""
rc=0
jobs_count=""
jobs_error=""

usage() {
	printf 'usage: dg-bar.sh label|waybar|menu\n' >&2
	exit 2
}

last_line() {
	sed '/^[[:space:]]*$/d' "$1" | tail -n 1
}

first_line() {
	sed -n 's/^[[:space:]]*//;/./{p;q;}' "$1"
}

find_dg() {
	if DG=$(command -v dg 2>/dev/null); then
		return 0
	fi
	DG="${DG_HOME:-${HOME:-}/.local}/bin/dg"
	[ -x "$DG" ]
}

run() {
	secs=$1
	shift
	rc=0
	timeout -k 1 "$secs" "$DG" "$@" >"$work/out" 2>"$work/err" </dev/null || rc=$?
}

timed_out() {
	[ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]
}

collect_state() {
	if ! command -v timeout >/dev/null 2>&1; then
		state=missing
		detail="dg bar: timeout not found; install coreutils"
		return
	fi
	if ! find_dg; then
		state=missing
		detail="dg bar: dg not found"
		return
	fi
	run "$TIMEOUT_SECS" daemon status
	if timed_out; then
		state=stuck
		detail="dg daemon status: no answer in $TIMEOUT_SECS s"
		return
	fi
	if [ "$rc" -ne 0 ]; then
		state=stuck
		detail=$(last_line "$work/err")
		[ -n "$detail" ] || detail="dg daemon status: exit $rc"
		return
	fi
	first=$(first_line "$work/out")
	case $first in
	"{"*)
		state=on
		detail="dg daemon: running"
		;;
	*)
		if grep 'does not answer' "$work/out" >"$work/hung"; then
			state=stuck
			detail=$(head -n 1 "$work/hung")
		else
			state=off
			detail="dg daemon: stopped"
		fi
		;;
	esac
}

job_listed() {
	if timed_out; then
		jobs_count="?"
		jobs_error="dg job list: no answer in $TIMEOUT_SECS s"
		return 1
	fi
	if [ "$rc" -ne 0 ]; then
		jobs_count="?"
		jobs_error=$(last_line "$work/err")
		[ -n "$jobs_error" ] || jobs_error="dg job list: exit $rc"
		return 1
	fi
}

collect_jobs() {
	jobs_count=""
	jobs_error=""
	: >"$work/jobs"
	case $1 in
	list | both)
		run "$TIMEOUT_SECS" job list
		job_listed || return 0
		cp "$work/out" "$work/jobs"
		;;
	esac
	[ "$1" != list ] || return 0
	run "$TIMEOUT_SECS" job list --json
	job_listed || return 0
	jobs_count=$(awk '{ n += gsub(/[{,]"name":/, "&") } END { print n + 0 }' "$work/out")
}

indent() {
	sed -e 's/^/  /'
}

markup_escape() {
	sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

json_string_body() {
	tr -d '\000-\010\013-\037\177' |
		sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e "s/$TAB/\\\\t/g" |
		awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }'
}

cmd_label() {
	collect_state
	text="dg $state"
	if [ "$state" = on ]; then
		collect_jobs count
		text="dg on $jobs_count"
	fi
	printf '%s\n' "$text"
	case $state in
	on | off) return 0 ;;
	*) return 1 ;;
	esac
}

cmd_waybar() {
	collect_state
	text=" "
	{
		printf '%s\n' "$detail"
		if [ "$state" = on ]; then
			collect_jobs both
			[ "$jobs_count" = 0 ] || text="$jobs_count"
			if [ -n "$jobs_error" ]; then
				printf '%s\n' "$jobs_error"
			else
				printf 'jobs (%s):\n' "$jobs_count"
				cat "$work/jobs"
			fi
		fi
	} >"$work/tooltip"
	tip=$(markup_escape <"$work/tooltip" | json_string_body)
	printf '{"text":"%s","tooltip":"%s","class":"%s"}\n' "$text" "$tip" "$state"
}

show() {
	printf '%s\n' "$1" | sh -c "$MENU_CMD" >/dev/null 2>&1 || true
}

act() {
	run "$ACTION_SECS" daemon "$1"
	if timed_out; then
		show "dg daemon $1: no answer in $ACTION_SECS s"
	elif [ "$rc" -eq 0 ]; then
		line=$(first_line "$work/out")
		show "${line:-dg daemon $1: done}"
	else
		line=$(last_line "$work/err")
		show "${line:-dg daemon $1: exit $rc}"
	fi
}

open_settings() {
	run "$ACTION_SECS" daemon settings
	url=$(first_line "$work/out")
	if timed_out; then
		show "dg daemon settings: no answer in $ACTION_SECS s"
		return
	fi
	if [ "$rc" -ne 0 ]; then
		line=$(last_line "$work/err")
		show "${line:-dg daemon settings: exit $rc}"
		return
	fi
	if ! printf '%s\n' "$url" | grep -Ex 'http://127\.0\.0\.1:[0-9]+/settings#code=[A-Za-z0-9_-]+' >/dev/null; then
		show "dg daemon settings: no local address"
		return
	fi
	(
		trap '' HUP
		sh -c "$OPEN_CMD \"\$1\"" sh "$url" || show "dg bar: could not open the settings page"
	) >/dev/null 2>&1 </dev/null &
}

cmd_menu() {
	collect_state
	{
		printf '%s\n' "$detail"
		case $state in
		on) printf 'Stop daemon\nOpen settings\n' ;;
		off) printf 'Start daemon\n' ;;
		esac
		if [ "$state" = on ] || [ "$state" = off ]; then
			collect_jobs list
			printf -- '--- jobs ---\n'
			if [ -n "$jobs_error" ]; then
				printf '%s\n' "$jobs_error" | indent
			else
				indent <"$work/jobs"
			fi
		fi
	} >"$work/menu"
	pick=$(sh -c "$MENU_CMD" <"$work/menu" 2>/dev/null) || pick=""
	case $state:$pick in
	on:"Stop daemon") act stop ;;
	on:"Open settings") open_settings ;;
	off:"Start daemon") act start ;;
	esac
}

[ $# -eq 1 ] || usage
case $1 in
label) cmd_label ;;
waybar) cmd_waybar ;;
menu) cmd_menu ;;
*) usage ;;
esac
