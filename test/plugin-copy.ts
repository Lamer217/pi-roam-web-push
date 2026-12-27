// The plugin as a Pi has it: a folder with its runtime dependencies in its own `node_modules`, which a plugin build
// bundles, and Pi Roam outside of it. Tested in place, Pi Roam is this repository's own dev dependency, and a build
// takes its contract files (`/v1/server/secrets`) for a package's, which it refuses.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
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
