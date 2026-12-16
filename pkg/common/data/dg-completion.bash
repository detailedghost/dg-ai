_dg() {
	local cur="${COMP_WORDS[COMP_CWORD]}" IFS=$'\n' tab=$'\t' word last prefix i n
	local -a words lines
	for ((i = 1; i <= COMP_CWORD; i++)); do
		word="${COMP_WORDS[i]}"
		n=${#words[@]}
		if ((n > 0)) && [[ "${words[n - 1]}" == -* ]] && [[ "$word" == "=" || "${words[n - 1]}" == *= ]]; then
			words[n - 1]="${words[n - 1]}$word"
		else
			words+=("$word")
		fi
	done
	last="${words[${#words[@]} - 1]}"
	prefix="${last%"$cur"}"
	lines=($(dg __complete "${words[@]}" 2>/dev/null))
	if [[ "${lines[0]}" == ":files" ]]; then
		compopt -o filenames 2>/dev/null
		COMPREPLY=($(compgen -f -- "$cur"))
		return 0
	fi
	lines=("${lines[@]%%${tab}*}")
	COMPREPLY=("${lines[@]#"$prefix"}")
}
complete -F _dg dg
