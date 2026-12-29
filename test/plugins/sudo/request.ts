// The sudo plugin's request in its place: the same name, the same people asked in the same way, and nothing behind it.
// `sudo-plugin.test.ts` has the real one.
import { admin, obj, plugin, str } from "@earendil-works/pi-roam/v1";

export const SudoStandIn = plugin("roam.sudo").request("run", {
	version: 1,
	input: obj({ command: str() }),
	answer: obj({}),
	answeredBy: { atLeast: admin },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	lasts: 15 * 60_000,
	describe: () => "Run it as root",
});
