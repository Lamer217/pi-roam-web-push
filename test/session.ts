// A real session whose agent runs on a scripted model in a worker process of its own, as a Pi runs one.
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type PagePerson, type TestServer, testModelProvider, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { rowsOf } from "./alerts-world.ts";

/** A new session of `by`'s right below Pi, named `name`, whose agent answers with `script`. */
export async function scriptedSession(
	server: TestServer,
	by: PagePerson,
	name: string,
	script: readonly string[],
): Promise<SessionId> {
	const { pi } = await thingsStore(server.host, context);
	const provider = await testModelProvider(server, { workspace: pi, by, script }, context);
	// The test model provider's plain model.
	const model = { provider, model: "faux-1" as ModelId, thinking: "off" } as const;
	return server.host.root(async (ctx) => {
		const { workspace } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: pi, name, input: { model, location: null }, by: { kind: "person", person: by.person } },
			ctx,
		);
		return sessionOf(workspace);
	}, context);
}

/** Has `who` write to `session`'s agent, which starts its worker. */
export const writeTo = (server: TestServer, session: SessionId, who: PagePerson): Promise<void> =>
	server.host.root(async (ctx) => {
		const author = { kind: "person", person: who.person, name: who.name } as const;
		await (await ctx.get(SessionControl, { session })).send({ text: "Go", author, requestId: uuidv7() }, ctx);
	}, context);

/** The last end the server was told of for `session`; it is told also of one nobody gets an alert of. */
export const toldOf = (server: TestServer, session: SessionId) =>
	rowsOf(server.dataDir, "told").find((row) => row.session === session)?.key as string | undefined;
