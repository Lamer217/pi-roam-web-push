// The real sudo plugin beside this one: whole Pis with real session workers, whose agents call `sudo_run`. Run it with that
// plugin's folder in `ROAM_SUDO`: `lamer217.sudo` 0.4.0, or `roam.sudo` 0.3.0 from before it was renamed. Without it these
// cases are skipped, as this plugin needs none.
//
// 0.3.0 asks every Admin of the session, 0.4.0 the owner and those Admins the owner allowed in its settings.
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
	isChordError,
	type JsonObject,
	type PersonId,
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
import { asking, ENDPOINT } from "./client.ts";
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
	approve(asked: Asked & { readonly session: SessionId }, password: string, who?: PagePerson): Promise<unknown>;
	decline(request: RequestId, who?: PagePerson): Promise<unknown>;
	/** An Admin of every session there, whom the owner allowed to approve unless `allowed` says no. From 0.4.0 on. */
	admin(name: string, allowed?: boolean): Promise<PagePerson>;
	/** Says as the owner whether `person` may approve. From 0.4.0 on. */
	allow(person: PersonId, allowed: boolean): Promise<unknown>;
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
/** The version of the sudo plugin these cases are for, by its name. */
const VERSIONS: Readonly<Record<string, string>> = { "roam.sudo": "0.3.0", "lamer217.sudo": "0.4.0" };
const SUDO_PLUGIN: { readonly name: string; readonly version: string } | undefined =
	ROAM_SUDO === undefined ? undefined : JSON.parse(readFileSync(join(ROAM_SUDO, "plugin.json"), "utf8"));
/** Whether it asks only the owner and whom the owner allowed. */
const asksAllowed = SUDO_PLUGIN?.name === "lamer217.sudo";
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
		const { name, version } = SUDO_PLUGIN!;
		assert.equal(version, VERSIONS[name], `${name} ${version} is no version these cases are for`);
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
	/** An Admin of every session there whom the plugin asks, unless `allowed` says no, with a device at `endpoint`. */
	const admin = async (name: string, allowed = true) => {
		const who = asksAllowed
			? await world.admin(name, allowed)
			: await person(world.server, { name, in: [world.home], role: "admin" }, context);
		const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
		await asking(world.server, who).subscribe(endpoint);
		return { who, endpoint };
	};
	/** Has `who` write in `session`, whose alerts concern them from then on. */
	const writes = (who: PagePerson, session: SessionId) =>
		(Object.create(world, { owner: { value: who } }) as SudoWorld).send(session);
	/** To which endpoints the requests of `session` were told, in order of their names. */
	const toldSudo = (session: SessionId) =>
		spied
			.filter(({ payload }) => {
				const says = JSON.parse(payload) as { readonly body: string; readonly session: string };
				return says.session === session && says.body === SUDO;
			})
			.map(({ endpoint }) => endpoint)
			.sort();
	/** Whether Pi lets `who` respond to `request`; it refuses whoever it doesn't ask. */
	const mayRespond = async (who: PagePerson, request: RequestId) =>
		(await world.server.client(who, context)).root(
			async (ctx) => withTicks(await ctx.get(Request, { request }), "respond") !== undefined,
			context,
		);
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
		assert.equal(one.view.type, `${SUDO_PLUGIN!.name}.run`);
		assert.ok(isSudoRequest(one.view.type));
		await until(() => spied.length === 1);
		await until(() => rows("sudo-people", one.session).length === 0);
		assert.equal(fake.started().length, 0);
		const { title, body, session, ...rest } = JSON.parse(spied[0]!.payload);
		assert.deepEqual([title, body, session, rest], ["Errands", SUDO, one.session, {}]);
		const tables = ["sudo-requests", "sudo-people", "sudo-claims", "open-requests", "participants", "reads", "told"];
		// A device's last send names no session.
		const kept = JSON.stringify([
			tables.map((table) => rows(table, one.session)),
			rowsOf(world.server.dataDir, "sends"),
		]);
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
		const { who: ben, endpoint } = await admin("Ben");
		const session = await world.session("Hello.", callAnswer("sudo_run", call()));
		// Ben writes too, so he is concerned.
		await world.send(session);
		await until(() => spied.length === 1);
		await writes(ben, session);
		const [one] = await world.requests(session, 1);
		// Who came once it was asked is an Admin like the others.
		const { who: cy } = await admin("Cy");
		assert.deepEqual(
			[await mayRespond(world.owner, one!.request), await mayRespond(ben, one!.request)],
			[true, true],
		);
		await assert.rejects(mayRespond(cy, one!.request));
		await until(() => rows("sudo-people", session).length === 2);
		assert.equal(spied.length, 1);
		for (const who of [world.owner, ben, cy]) {
			const page = await world.server.client(who, context);
			await page.get(ViewOpen, { view: uuidv7() }, context);
		}
		await until(() => rows("sudo-people", session).length === 0);
		assert.deepEqual(says().slice(1), [SUDO, SUDO]);
		assert.deepEqual(toldSudo(session), [endpoint, ENDPOINT].sort());
		await world.decline(one!.request);
		await world.done(session);
	});

	const onlyAllowed = { skip: !asksAllowed && "this version asks every Admin" };

	it("tells no Admin whom the owner didn't allow, whatever they have open", onlyAllowed, async () => {
		const { who: ann } = await admin("Ann", false);
		const session = await world.session("Hello.", callAnswer("sudo_run", call()));
		await world.send(session);
		await until(() => says().includes("Finished"));
		const leave = [await looking(session), await looking(session, ann)];
		await writes(ann, session);
		const [one] = await world.requests(session, 1);
		assert.ok(await mayRespond(world.owner, one!.request));
		await assert.rejects(mayRespond(ann, one!.request));
		await until(() => rows("sudo-people", session).length === 2);
		for (const close of leave) await close();
		// Nor by a page opened since.
		await (await world.server.client(ann, context)).get(ViewOpen, { view: uuidv7() }, context);
		await until(() => toldSudo(session).length > 0);
		await delay(300);
		assert.deepEqual(toldSudo(session), [ENDPOINT]);
		assert.deepEqual(
			rows("sudo-people", session).map((row) => [row.person, row.addressed]),
			[[ann.person, 0]],
		);
		await world.decline(one!.request);
		await world.done(session);
	});

	for (const [when, name] of [
		["while they had the session in sight", "Bob"],
		["before they opened a page", "Dora"],
	] as const)
		it(`still tells an Admin taken off the allowed ones ${when}, who can't settle it`, onlyAllowed, async () => {
			const { who, endpoint } = await admin(name);
			const session = await world.session("Hello.", callAnswer("sudo_run", call()));
			await world.send(session);
			await until(() => says().includes("Finished"));
			const ownerLeaves = await looking(session);
			const leaves = name === "Bob" ? await looking(session, who) : undefined;
			await writes(who, session);
			const [one] = await world.requests(session, 1);
			assert.ok(await mayRespond(who, one!.request), "they were asked");
			// With a page open, Web Push knows by now that Pi asks them.
			const addressed = leaves === undefined ? 0 : 1;
			await until(() =>
				rows("sudo-people", session).some((row) => row.person === who.person && row.addressed === addressed),
			);
			await world.allow(who.person, false);
			// The sudo plugin takes no word of theirs any more.
			const forbidden = (error: unknown) => isChordError(error, "forbidden");
			await assert.rejects(world.approve({ session, ...one! }, "", who), forbidden);
			await assert.rejects(world.decline(one!.request, who), forbidden);
			assert.deepEqual(toldSudo(session), []);
			if (leaves === undefined)
				await (await world.server.client(who, context)).get(ViewOpen, { view: uuidv7() }, context);
			else await leaves();
			await ownerLeaves();
			// Pi still lets them read the session, and tells them no more than its title.
			await until(() => toldSudo(session).length >= 2);
			await delay(300);
			assert.deepEqual(toldSudo(session), [endpoint, ENDPOINT].sort());
			const theirs = spied.filter((sent) => sent.endpoint === endpoint).map(({ payload }) => JSON.parse(payload));
			assert.deepEqual(
				theirs.filter(({ body }) => body === SUDO),
				[{ title: "Errands", body: SUDO, session }],
			);
			assert.equal(fake.started().length, 0, "their yes started nothing");
			// The owner's yes is the only one that counts.
			await world.approve({ session, ...one! }, "");
			await world.done(session);
			assert.deepEqual(
				fake.started().map(({ argv }) => argv.at(-1)),
				[ARGUMENT],
			);
			assert.deepEqual(toldSudo(session), [endpoint, ENDPOINT].sort());
		});

	it("never started the machine's own sudo", () => {
		assert.ok(existsSync(join(fake.FOLDER, "fake-sudo")));
		onlyFake(fake.PLUGIN);
	});
});
