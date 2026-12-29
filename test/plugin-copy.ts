// The plugin as a Pi has it: a folder with its runtime dependencies in its own `node_modules`, which a plugin build
// bundles, and Pi Roam outside of it. Tested in place, Pi Roam is this repository's own dev dependency, and a build
// takes its contract files (`/v1/server/secrets`) for a package's, which it refuses.
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** A copy of the plugin in a temporary folder, removed when the file's tests end. */
export function pluginCopy(): string {
	const copy = realpathSync(mkdtempSync(join(tmpdir(), "web-push-plugin-")));
	after(() => rmSync(copy, { recursive: true, force: true }));
	copyPluginTo(copy);
	return copy;
}

/**
 * A copy with the worker facet alone, for a test that serves the server's parts itself, with a transport of its own in
 * the network's place.
 */
export function workerCopy(): string {
	const copy = pluginCopy();
	for (const facet of ["server.ts", "web.tsx"]) rmSync(join(copy, facet));
	return copy;
}

/** One notification a `spiedCopy` handed to its push service: to which endpoint, and its payload. */
export type Spied = { readonly endpoint: string; readonly payload: string };

/** What the push service of a `spiedCopy` answers each notification: an HTTP status. */
export type Service = { answers: () => Promise<number> };

/**
 * A copy whole but for the network: its server facet hands every notification to `spied` in this process. `waits`, code
 * for a `Waits`, takes the place of the alerts' own.
 */
export function spiedCopy(waits?: string): {
	readonly plugin: string;
	readonly spied: Spied[];
	readonly service: Service;
} {
	const plugin = pluginCopy();
	const spied: Spied[] = [];
	const service: Service = { answers: async () => 201 };
	const key = `web-push.spied:${plugin}`;
	const send = async ({ endpoint }: { readonly endpoint: string }, payload: string) => {
		spied.push({ endpoint, payload });
		const statusCode = await service.answers();
		if (statusCode < 300) return { statusCode };
		throw Object.assign(new Error("Received unexpected response code"), { statusCode });
	};
	Object.assign(globalThis, { [key]: send });
	after(() => void Reflect.deleteProperty(globalThis, key));
	const facet = readFileSync(join(plugin, "server.ts"), "utf8");
	const sending = `{
		resolve: async () => [{ address: "142.250.74.74", family: 4 }],
		send: (globalThis as never)[${JSON.stringify(key)}],
	}`;
	const alerts = waits === undefined ? "serveAlerts(host)" : `serveAlerts(host, ${waits})`;
	writeFileSync(
		join(plugin, "server.ts"),
		facet.replace("servePush(host)", `servePush(host, ${sending})`).replace("serveAlerts(host)", alerts),
	);
	return { plugin, spied, service };
}

/** Copies the plugin's own files and its runtime dependencies into folder `to`, made if missing. */
export function copyPluginTo(to: string): void {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(ROOT, { withFileTypes: true }))
		if (entry.isFile() && /\.(?:ts|tsx|json)$/.test(entry.name)) cpSync(join(ROOT, entry.name), join(to, entry.name));
	for (const from of runtimePackages())
		cpSync(from, join(to, relative(ROOT, from)), {
			recursive: true,
			// A nested package is copied by itself, when it is a runtime one.
			filter: (path) => basename(path) !== "node_modules",
		});
}

/** The folders of the packages the plugin's `dependencies` lead to, theirs included. */
function runtimePackages(): Set<string> {
	const found = new Set<string>();
	const walk = (folder: string) => {
		const { dependencies = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
			readonly dependencies?: Readonly<Record<string, string>>;
		};
		for (const name of Object.keys(dependencies)) {
			const dependency = packageFolder(name, folder);
			if (found.has(dependency)) continue;
			found.add(dependency);
			walk(dependency);
		}
	};
	walk(ROOT);
	return found;
}

/** The folder of package `name` as code in `from` finds it: in the nearest `node_modules`, up to this repository's. */
function packageFolder(name: string, from: string): string {
	for (let at = from; !relative(ROOT, at).startsWith(".."); at = dirname(at)) {
		const folder = join(at, "node_modules", name);
		if (existsSync(join(folder, "package.json"))) return folder;
	}
	throw new Error(`${name}, a runtime dependency, is not installed; run npm install.`);
}
