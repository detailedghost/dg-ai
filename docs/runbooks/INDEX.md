# Runbooks

## dg

- [Clockout weekly timesheet](clockout.md) - Plan, apply, verify and submit a weekly Clockify timesheet with /dg:clockout and dg clockout.
  `team:dg` `component:clockout` `type:cli`
  Owner: dg maintainers - verified 2026-12-07
- [dg.db and the credential move](dg-db.md) - Move the credentials from credentials.db into dg.db behind the db.migrate gate, read the lines the move prints, fix a data-key failure, and roll back by hand.
  `team:dg` `component:dg-db` `type:cli`
  Owner: dg maintainers - verified 2026-12-16
- [Native daemon](native-daemon.md) - Tell which runtime runs the dg daemon, opt out of the native daemon, and fix a daemon that runs on Bun when it should run native.
  `team:dg` `component:daemon` `type:cli`
  Owner: dg maintainers - verified 2026-12-15
- [pw Blood Browser](pw-blood-browser.md) - Tell which browser a pw session runs in, turn Blood Browser off, and act on the start notice, the switch notice and the stayed line.
  `team:dg` `component:pw` `type:cli`
  Owner: dg maintainers - verified 2026-12-26
- [Snipe timed drop purchase](snipe.md) - Record a shop recipe, test drive it, and run it at a timed drop with /dg:snipe and dg snipe.
  `team:dg` `component:snipe` `type:cli`
  Owner: dg maintainers - verified 2026-12-21
- [Snipe final check](snipe-final-check.md) - Hand a new agent session the steps to check dg snipe on the drop machine, from setup to the drop run.
  `team:dg` `component:snipe` `type:cli`
  Owner: dg maintainers - verified 2026-12-21
