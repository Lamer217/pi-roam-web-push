// The plugin as a Pi has it: a folder Pi Roam lies outside of. Tested in place, Pi Roam is this repository's own dev
// dependency, and a plugin build takes its contract files (`/v1/server/secrets`) for a package's, which it refuses.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Copies the plugin's own files into folder `to`, made if missing, its dependencies linked. */
export function copyPluginTo(to: string): void {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(ROOT, { withFileTypes: true }))
		if (entry.isFile() && /\.(?:ts|tsx|json)$/.test(entry.name)) cpSync(join(ROOT, entry.name), join(to, entry.name));
	symlinkSync(join(ROOT, "node_modules"), join(to, "node_modules"), "dir");
}
