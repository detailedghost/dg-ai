#compdef dg
_dg() {
	local -a lines values displays
	local line tab=$'\t'
	lines=("${(@f)$(dg __complete "${(@)words[2,CURRENT]}" 2>/dev/null)}")
	if [[ "${lines[1]}" == ":files" ]]; then
		[[ "$PREFIX" == -*=* ]] && compset -P '*='
		_files
		return
	fi
	for line in "${lines[@]}"; do
		[[ -n "$line" ]] || continue
		values+=("${line%%${tab}*}")
		if [[ "$line" == *${tab}* ]]; then
			displays+=("${line%%${tab}*} -- ${line#*${tab}}")
		else
			displays+=("$line")
		fi
	done
	(( ${#values} )) && compadd -l -d displays -a values
}
if [[ "${funcstack[1]}" == "_dg" ]]; then
	_dg "$@"
else
	compdef _dg dg
fi
