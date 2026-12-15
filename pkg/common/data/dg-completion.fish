function __dg
	set -l words (commandline -opc)
	set -e words[1]
	set -l current (commandline -ct)
	set -l lines (dg __complete $words "$current" 2>/dev/null)
	if test "$lines[1]" = ":files"
		__fish_complete_path "$current"
		return
	end
	printf '%s\n' $lines
end
complete -c dg -f -a '(__dg)'
