# Bar module

`pkg/skills-cli/dg-bar.sh` shows the dg daemon in polybar or waybar. It is one
POSIX `sh` script. It has no resident process. The bar runs it on a timer, and
it exits each time.

The script runs only these `dg` commands:

| Command | Used for | Time limit |
| --- | --- | --- |
| `dg daemon status` | The state | 5 s |
| `dg job list --json` | The job count | 5 s |
| `dg job list` | The job list in the waybar tooltip and in the menu | 5 s |
| `dg daemon start` | The `Start daemon` menu entry | 30 s |
| `dg daemon stop` | The `Stop daemon` menu entry | 30 s |
| `dg daemon settings` | The `Open settings` menu entry | 30 s |

It works with the native `dg` and with the Bun `dg`. It needs `timeout` from
coreutils. Stop is the plain stop. It has no `--force`.

## Words

| Word | Output |
| --- | --- |
| `label` | One line of plain text for polybar |
| `waybar` | One line of JSON for waybar: `text`, `tooltip`, `class` |
| `menu` | Opens a menu with the state, Start or Stop, `Open settings` when the daemon runs, and the jobs. Job lines start with two spaces, so job text cannot pass for an entry. |

## States

| State | `label` text | waybar `class` | Meaning |
| --- | --- | --- | --- |
| on | `dg on 2` | `on` | The daemon runs. The number is the count of jobs in `dg job list --json`. `?` means the job list failed. |
| off | `dg off` | `off` | No daemon runs. |
| stuck | `dg stuck` | `stuck` | `dg daemon status` failed, took longer than the time limit, or says the daemon does not answer. |
| missing | `dg missing` | `missing` | No `dg` was found, or `timeout` is not installed. |

`label` exits 0 for `on` and `off`, and 1 for `stuck` and `missing`. polybar
uses the exit code to pick `format-fail`. `waybar` always exits 0.

The waybar tooltip lists the jobs. In the `stuck` and `missing` states it shows
the reason. The tooltip text is escaped for Pango markup and for JSON.

In waybar the ghost icon shows the state: colored for `on`, gray for `off`, red for
`stuck` and `missing`. `text` holds only the job count. It is one space when there
is no job, because waybar hides a module with empty text.

The polybar label holds fixed words and a number. It never holds job text, so
a job name cannot inject a `%{...}` format tag.

A stuck daemon has no Start or Stop entry. Run `dg daemon stop --force` in a
terminal.

`Open settings` opens a page of the native daemon that lists the `pw.phi_sites`
and adds one. The address works once and for 60 seconds. The page works for 10
minutes. With the Bun daemon, the menu shows
`dg daemon: settings need the native daemon.`

## Find dg

The script uses `dg` from `PATH`. If there is none, it uses
`${DG_HOME:-$HOME/.local}/bin/dg`. A bar often starts with a short `PATH`, so
the second path matters.

## Poll cost

Each `label` poll in the `on` state starts two `dg` processes. Each `waybar` poll
in the `on` state starts three. The menu starts two. The count comes from the JSON list, so a
job source path with a newline cannot add to it. Each poll in the `off`
and `stuck` states starts one. One measured run on a 2020 laptop:

| Command | Native `dg` | Bun `dg` |
| --- | --- | --- |
| `dg daemon status` | 6.6 ms, 16 MB peak | 39 ms, 36 MB peak |
| `dg job list` or `--json` | 55 ms, 26 MB peak | 56 ms, 41 MB peak |

Use `interval = 5`, as in the samples. An old CPU runs the Bun `dg` more slowly.
If `time dg daemon status` takes more than 300 ms there, use 60 or more. A
state change shows at the next poll.

## Settings

| Variable | Default | Use |
| --- | --- | --- |
| `DG_BAR_MENU` | `dmenu -i -l 20 -p dg` | The menu command. It reads lines on stdin and prints the pick. |
| `DG_BAR_OPEN` | `xdg-open` | The command that opens the settings page. It gets the address as its last argument. |
| `DG_BAR_TIMEOUT` | `5` | Seconds to wait for `dg daemon status` and `dg job list`. |
| `DG_HOME` | `$HOME/.local` | The folder that holds `bin/dg`, when `dg` is not on `PATH`. |

## polybar

Copy `dg-bar.sh` to `~/.config/polybar/scripts/` and make it executable. Add the
module, then add `dg` to `modules-right`.

```ini
[module/dg]
type = custom/script
exec = ~/.config/polybar/scripts/dg-bar.sh label
interval = 5
click-left = ~/.config/polybar/scripts/dg-bar.sh menu
format-fail = <label-fail>
label-fail = %output%
format-fail-foreground = #e06c75
```

The click opens `dmenu`. Set `DG_BAR_MENU` in the click line to use another
menu, for example `click-left = DG_BAR_MENU='rofi -dmenu -i' ~/.config/polybar/scripts/dg-bar.sh menu`.

## waybar

Copy `dg-bar.sh` to `~/.config/waybar/scripts/` and make it executable. Copy the
folder `pkg/skills-cli/bar-icons` to `~/.config/waybar/icons`. Waybar
has no `dmenu`. Use a Wayland menu that reads stdin, such as `fuzzel --dmenu`,
`wofi --dmenu` or `bemenu`.

```jsonc
"custom/dg": {
  "exec": "~/.config/waybar/scripts/dg-bar.sh waybar",
  "return-type": "json",
  "format": "{}",
  "interval": 5,
  "tooltip": true,
  "on-click": "DG_BAR_MENU='fuzzel --dmenu' ~/.config/waybar/scripts/dg-bar.sh menu"
}
```

Add `"custom/dg"` to `modules-right`. To show the ghost, add this to the
waybar `style.css`:

```css
#custom-dg {
  background-image: url("icons/ghost-on.svg");
  background-repeat: no-repeat;
  background-position: 8px center;
  background-size: 20px 20px;
  padding: 0 8px 0 32px;
}
#custom-dg.off { background-image: url("icons/ghost-off.svg"); }
#custom-dg.stuck, #custom-dg.missing { background-image: url("icons/ghost-error.svg"); }
```

## Try it

1. Run `dg-bar.sh label` in a terminal. It prints `dg on 0` or similar.
2. Run `dg-bar.sh waybar`. It prints one JSON line.
3. Reload the bar and click the module.
