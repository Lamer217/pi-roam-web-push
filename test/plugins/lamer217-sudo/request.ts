// The request of `../sudo` under the sudo plugin's new name, alike in all else. A plugin's build takes only what is in its
// own folder, so it is written out here.
import { admin, obj, plugin, str } from "@earendil-works/pi-roam/v1";

export const RenamedSudoStandIn = plugin("lamer217.sudo").request("run", {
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
