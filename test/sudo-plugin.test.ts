// The real sudo plugin, 0.3.0, beside this one: whole Pis with real session workers, whose agents call `sudo_run`. That
// version is still `roam.sudo`; `sudo.test.ts` has the new name, `lamer217.sudo`, on a stand-in. Run it with that plugin's
// folder in `ROAM_SUDO`; without it these cases are skipped, as this plugin needs none.
//
// Nothing here starts the machine's sudo. The plugin loaded is the copy its own tests make, whose one path to sudo names
// their stand-in (`test/fake.ts` there); each case checks so first. That stand-in asks for no password here, and no
// notification leaves this process.
import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type JsonObject,
	Request,
	type RequestId,
	type SessionId,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callAnswer, callsAnswer, type PagePerson, person, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ViewOpen } from "../contract.ts";
import { isSudoRequest } from "../sudo.ts";
import { rowsOf } from "./alerts-world.ts";
import { asking } from "./client.ts";
import { spiedCopy } from "./plugin-copy.ts";

type Asked = { readonly request: RequestId; readonly input: JsonObject; readonly view: { readonly type: string } };
/** The parts used of `World`, the sudo plugin's own test world. */
type SudoWorld = {
	server: TestServer;
	readonly owner: PagePerson;
	readonly home: WorkspaceId;
	model(...script: string[]): Promise<object>;
	session(...script: string[]): Promise<SessionId>;
	send(session: SessionId): Promise<unknown>;
	requests(session: SessionId, count: number): Promise<Asked[]>;
	mainEntries(session: SessionId, done: (cards: readonly RequestId[]) => boolean): Promise<object>;
	approve(asked: Asked & { readonly session: SessionId }, password: string): Promise<unknown>;
	decline(request: RequestId): Promise<unknown>;
	done(session: SessionId): Promise<unknown>;
	close(): Promise<void>;
};
type Fake = {
	readonly FOLDER: string;
	readonly PLUGIN: string;
	installed(name: string, askMs?: number): string;
	policy(policy: object): void;
	program(name: string, script: string): string;
	started(): readonly { readonly argv: readonly string[] }[];
	forget(): void;
};

const ROAM_SUDO = process.env.ROAM_SUDO;
const SUDO = "Needs your approval to run a command as root";
// Words that must stay in the request.
const ARGUMENT = "zebra-argument";
const REASON = "quokka-reason";

describe("beside the real sudo plugin", { skip: ROAM_SUDO === undefined && "ROAM_SUDO names no folder" }, () => {
	let copy = "";
	const at = (file: string) => pathToFileURL(join(copy, file)).href;
	const { plugin, spied } = spiedCopy("{ retryDelaysMs: [1, 1, 1], sightMs: 60_000, reconnectMs: 1000 }");
	let fake: Fake;
	let start: (sudo: string) => Promise<SudoWorld>;
	let command: string;
	let world: SudoWorld;

	/** The stand-in's own path is the only one in `copy`'s way to sudo, and it lies in the tests' folder. */
	const onlyFake = (installed: string) => {
		const text = readFileSync(join(installed, "sudo-path.ts"), "utf8");
		const [, path] = /export const SUDO = "([^"]+)"/.exec(text) ?? [];
		assert.ok(
			path?.startsWith(`${fake.FOLDER}/`) && !text.includes('"/usr/bin/sudo"'),
			"the copy names the stand-in",
		);
		assert.match(readFileSync(path, "utf8"), /Stands in for sudo in the tests/);
		return installed;
	};

	before(async () => {
		assert.equal(JSON.parse(readFileSync(join(ROAM_SUDO!, "plugin.json"), "utf8")).version, "0.3.0");
		// Read from a copy with this folder's packages, so that its tests' code and this run on one Pi Roam.
		copy = realpathSync(mkdtempSync(join(tmpdir(), "web-push-sudo-")));
		const left = ["node_modules", ".git"];
		cpSync(ROAM_SUDO!, copy, { recursive: true, filter: (path) => !left.includes(basename(path)) });
		symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(copy, "node_modules"));
		fake = await import(at("test/fake.ts"));
		const { World } = await import(at("test/world.ts"));
		start = async (sudo) => {
			const world: SudoWorld = await World.start(onlyFake(sudo), plugin);
			await asking(world.server, world.owner).subscribe();
			return world;
		};
		command = fake.program("ok", "exit 0");
		world = await start(fake.PLUGIN);
	});
	after(async () => {
		await world?.close();
		rmSync(copy, { recursive: true, force: true });
	});
	beforeEach(() => {
		spied.length = 0;
		fake.forget();
		fake.policy({});
	});

	const says = () => spied.map(({ payload }) => (JSON.parse(payload) as { readonly body: string }).body);
	const until = async (done: () => boolean) => {
		while (!done()) await delay(20);
	};
	const rows = (table: string, session: SessionId, at = world) =>
		rowsOf(at.server.dataDir, table).filter((row) => row.session === session);
	const call = (argument = ARGUMENT) => ({ program: command, args: [argument], reason: REASON });
	const spawn = (args: JsonObject) =>
		`tools.pi__subagents__tools__spawn(${JSON.stringify({ task: "Do it.", tools: ["sudo_run"], once: true, ...args })})`;
	const script = (...lines: string[]) =>
		callAnswer("codemode", { code: `await Promise.all([${lines.join(", ")}]); return "started";` });

	/** A session whose main agent asks once; its request. */
	const asked = async (at = world) => {
		const session = await at.session(callAnswer("sudo_run", call()));
		await at.send(session);
		return { session, ...(await at.requests(session, 1))[0]! };
	};
	/** `who` has `session` in sight until the answer is called. */
	const looking = async (session: SessionId, who = world.owner, at = world) => {
		const page = await at.server.client(who, context);
		const view = uuidv7();
		await page.get(ViewOpen, { view }, context);
		await asking(at.server, who).viewing({ session, view, visible: true, beat: 0 });
		return () => page.close(context);
	};

	it("tells of its request once, by its type, and of the run's end as ever", async () => {
		const one = await asked();
		assert.equal(one.view.type, "roam.sudo.run");
		assert.ok(isSudoRequest(one.view.type));
		await until(() => spied.length === 1);
		await until(() => rows("sudo-people", one.session).length === 0);
		assert.equal(fake.started().length, 0);
		const { title, body, session, ...rest } = JSON.parse(spied[0]!.payload);
		assert.deepEqual([title, body, session, rest], ["Errands", SUDO, one.session, {}]);
		const tables = ["sudo-requests", "sudo-people", "sudo-claims", "open-requests", "reads", "sends", "told"];
		const kept = JSON.stringify(tables.map((table) => rows(table, one.session)));
		for (const word of [ARGUMENT, REASON, command, fake.FOLDER, "sudo_run"])
			assert.ok(!`${spied[0]!.payload}${kept}`.includes(word), word);
		// The stand-in for sudo lets this account in without a password.
		await world.approve(one, "");
		await world.done(one.session);
		await until(() => spied.length === 2);
		assert.deepEqual(says(), [SUDO, "Finished"]);
		assert.deepEqual(
			fake.started().map(({ argv }) => argv.at(-1)),
			[ARGUMENT],
		);
		await until(() => ["sudo-requests", "sudo-claims"].every((table) => rows(table, one.session).length === 0));
	});

	it("tells of a subagent's request once, though the main conversation shows it too", async () => {
		const model = await world.model(callAnswer("sudo_run", call()), "Reported.");
		const session = await world.session(script(spawn({ name: "helper", model } as JsonObject)));
		await world.send(session);
		const [one] = await world.requests(session, 1);
		await world.mainEntries(session, (cards) => cards.includes(one!.request));
		await until(() => spied.length === 1);
		await until(() => rows("sudo-people", session).length === 0);
		await world.decline(one!.request);
		await world.done(session);
		await until(() => spied.length === 2);
		assert.deepEqual(says(), [SUDO, "Finished"]);
	});

	it("tells of each of several at a time", async () => {
		const model = await world.model(
			callsAnswer([
				{ tool: "sudo_run", args: call("a") },
				{ tool: "sudo_run", args: call("b") },
			]),
			"Reported.",
		);
		const session = await world.session(script(spawn({ name: "pair", model } as JsonObject)));
		await world.send(session);
		const both = await world.requests(session, 2);
		await world.mainEntries(session, (cards) => both.every(({ request }) => cards.includes(request)));
		await until(() => spied.length === 2 && rows("sudo-people", session).length === 0);
		for (const { request } of both) await world.decline(request);
		await world.done(session);
		await until(() => spied.length === 3);
		assert.deepEqual(says(), [SUDO, SUDO, "Finished"]);
	});

	for (const [what, settle] of [
		["approved", (one: Asked & { session: SessionId }) => world.approve(one, "")],
		["declined", (one: Asked & { session: SessionId }) => world.decline(one.request)],
	] as const)
		it(`says nothing of one ${what} while its person looks`, async () => {
			const session = await world.session(callAnswer("sudo_run", call()));
			const leave = await looking(session);
			await world.send(session);
			const [request] = await world.requests(session, 1);
			await until(() => rows("sudo-people", session).length === 1);
			await settle({ session, ...request! });
			await world.done(session);
			await until(() => rows("sudo-requests", session).length === 0);
			await leave();
			assert.ok(!says().includes(SUDO));
		});

	it("says nothing of one that expired", async () => {
		const short = await start(fake.installed("short", 2500));
		try {
			const session = await short.session(callAnswer("sudo_run", call()));
			const leave = await looking(session, short.owner, short);
			await short.send(session);
			await until(() => rows("sudo-people", session, short).length === 1);
			await until(() => rows("sudo-requests", session, short).length === 0);
			await leave();
			await short.done(session);
			assert.ok(!says().includes(SUDO));
		} finally {
			await short.close();
		}
	});

	it("keeps what waits across an Apply and a restart, and tells each once", async () => {
		const session = await world.session(callAnswer("sudo_run", call()));
		const leave = await looking(session);
		await world.send(session);
		const [one] = await world.requests(session, 1);
		await until(() => rows("sudo-people", session).length === 1);
		appendFileSync(join(plugin, "sudo.ts"), "\n// Another version of it.\n");
		await until(() => world.server.plugins.value.dirty.length > 0);
		await world.server.apply(context);
		assert.equal(rows("sudo-requests", session).length, 1);
		await leave();
		await until(() => spied.length === 1);
		await until(() => rows("sudo-people", session).length === 0);

		const other = await world.session(callAnswer("sudo_run", call()));
		await looking(other);
		await world.send(other);
		await until(() => rows("sudo-people", other).length === 1);
		world.server = await world.server.restart(context);
		await until(() => spied.length === 2);
		await until(() => rows("sudo-people", other).length === 0);
		assert.deepEqual(says(), [SUDO, SUDO]);

		const [second] = await world.requests(other, 1);
		await world.decline(one!.request);
		await world.decline(second!.request);
		await Promise.all([world.done(session), world.done(other)]);
		await until(() => spied.length === 4);
		assert.deepEqual(says().slice(2), ["Finished", "Finished"]);
	});

	it("tells those Pi lets approve it, and no other Admin", async () => {
		const ben = await person(world.server, { name: "Ben", in: [world.home], role: "admin" }, context);
		await asking(world.server, ben).subscribe("https://fcm.googleapis.com/fcm/send/ben");
		const session = await world.session("Hello.", callAnswer("sudo_run", call()));
		// Ben writes too, so he is concerned.
		await world.send(session);
		await until(() => spied.length === 1);
		const { World } = await import(at("test/world.ts"));
		await World.prototype.send.call(Object.assign(Object.create(world), { owner: ben }), session);
		const [one] = await world.requests(session, 1);
		const mayRespond = async (who: PagePerson) =>
			(await world.server.client(who, context)).root(
				async (ctx) => withTicks(await ctx.get(Request, { request: one!.request }), "respond") !== undefined,
				context,
			);
		// Who came once it was asked is an Admin like the others.
		const cy = await person(world.server, { name: "Cy", in: [world.home], role: "admin" }, context);
		assert.deepEqual([await mayRespond(world.owner), await mayRespond(ben)], [true, true]);
		await assert.rejects(mayRespond(cy));
		await until(() => rows("sudo-people", session).length === 2);
		assert.equal(spied.length, 1);
		for (const who of [world.owner, ben, cy]) {
			const page = await world.server.client(who, context);
			await page.get(ViewOpen, { view: uuidv7() }, context);
		}
		await until(() => rows("sudo-people", session).length === 0);
		assert.deepEqual(says().slice(1), [SUDO, SUDO]);
		await world.decline(one!.request);
		await world.done(session);
	});

	it("never started the machine's own sudo", () => {
		assert.ok(existsSync(join(fake.FOLDER, "fake-sudo")));
		onlyFake(fake.PLUGIN);
	});
});
