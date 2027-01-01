import { addressChecks } from "../address/doctor";
import { adrChecks } from "../adr/doctor";
import { assignChecks } from "../assign/doctor";
import { batchOpenChecks } from "../batch-open/doctor";
import { backupChecks } from "../backup/doctor";
import { bgChecks } from "../bg/doctor";
import { catchupChecks } from "../catchup/doctor";
import { chainChecks } from "../chain/doctor";
import { clipboardImageChecks } from "../clipboard-image/doctor";
import { completionChecks } from "../completion/doctor";
import { configChecks } from "../config/doctor";
import { credentialsChecks } from "../credentials/doctor";
import { dbChecks } from "../db/doctor";
import { demoChecks } from "../demo/doctor";
import { depsUpgradeChecks } from "../deps-upgrade/doctor";
import { erdChecks } from "../erd/doctor";
import { fileChecks } from "../file/doctor";
import { formatChecks } from "../format/doctor";
import { standupChecks } from "../standup/doctor";
import { clockoutChecks } from "../clockout/doctor";
import { hooksChecks } from "../hooks/doctor";
import { inboxChecks } from "../inbox/doctor";
import { cleanChecks } from "../install/clean-doctor";
import { installChecks } from "../install/doctor";
import { jotChecks } from "../jot/doctor";
import { launchChecks } from "../launch/doctor";
import { meaningfulChecks } from "../meaningful/doctor";
import { monolithChecks } from "../monolith/doctor";
import { overwatchSnapshotChecks } from "../overwatch-snapshot/doctor";
import { pluginChecks } from "../plugin/doctor";
import { polishChecks } from "../polish/doctor";
import { protoChecks, prototypeChecks } from "../proto/doctor";
import { updateChecks } from "../update/doctor";
import { verifyChecks } from "../verify/doctor";
import { proxyChecks } from "../proxy/doctor";
import { pwChecks, pwCodeChecks } from "../pw/doctor";
import { requireExtensionChecks } from "../require-extension/doctor";
import { rerunChecks } from "../rerun/doctor";
import { skillChecks } from "../skill/doctor";
import { sniffChecks } from "../sniff/doctor";
import { snipeChecks } from "../snipe/doctor";
import { ssmsChecks } from "../ssms/doctor";
import { specChecks } from "../spec/doctor";
import { noticesChecks } from "../notices-doctor";
import { notifyChecks } from "../notify-doctor";
import { stashChecks } from "../stash/doctor";
import { statChecks } from "../stat/doctor";
import { testLiveChecks } from "../test-live/doctor";
import { thrashChecks } from "../thrash/doctor";
import { trackChecks } from "../track/doctor";
import { vcsProviderChecks } from "../vcs-provider/doctor";
import { worktreeChecks } from "../worktree/doctor";
import type { DoctorRegistry } from "./runner";
import { isCliOnly } from "./checks";
import { longRunningJitCheck } from "./jit";
import { dgLauncherCheck, SHARED_ITEM, sharedChecks } from "./shared";

export const DOCTOR_REGISTRY: DoctorRegistry = {
	[SHARED_ITEM]: [...sharedChecks, dgLauncherCheck(isCliOnly), longRunningJitCheck()],
	inbox: inboxChecks,
	credentials: credentialsChecks,
	db: dbChecks,
	erd: erdChecks,
	"test-live": testLiveChecks,
	install: installChecks,
	clean: cleanChecks,
	completion: completionChecks,
	notices: noticesChecks,
	notify: notifyChecks,
	config: configChecks,
	"batch-open": batchOpenChecks,
	launch: launchChecks,
	demo: demoChecks,
	rerun: rerunChecks,
	stash: stashChecks,
	address: addressChecks,
	thrash: thrashChecks,
	chain: chainChecks,
	catchup: catchupChecks,
	file: fileChecks,
	"deps-upgrade": depsUpgradeChecks,
	meaningful: meaningfulChecks,
	"vcs-provider": vcsProviderChecks,
	"clipboard-image": clipboardImageChecks,
	proto: protoChecks,
	prototype: prototypeChecks,
	update: updateChecks,
	verify: verifyChecks,
	proxy: proxyChecks,
	"overwatch-snapshot": overwatchSnapshotChecks,
	worktree: worktreeChecks,
	spec: specChecks,
	adr: adrChecks,
	assign: assignChecks,
	monolith: monolithChecks,
	jot: jotChecks,
	backup: backupChecks,
	bg: bgChecks,
	stat: statChecks,
	sniff: sniffChecks,
	snipe: snipeChecks,
	format: formatChecks,
	standup: standupChecks,
	clockout: clockoutChecks,
	plugin: pluginChecks,
	skill: skillChecks,
	ssms: ssmsChecks,
	track: trackChecks,
	hooks: hooksChecks,
	"require-extension": requireExtensionChecks,
	polish: polishChecks,
	pw: pwChecks,
	"pw-code": pwCodeChecks,
};
