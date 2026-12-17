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
