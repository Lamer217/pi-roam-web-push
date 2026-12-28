// What an alert says: each kind's fixed line and the session's title, cut to its limit in graphemes with its
// whitespace and control characters settled.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { alertPayload, TITLE_MAX, titleOf } from "../alert.ts";
import type { AlertKind } from "../contract.ts";

const graphemes = (text: string): string[] => Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);

const SESSION = ids.session("0195f0e0-0000-7000-8000-000000000001");

it("keeps a title of exactly 40 graphemes", () => {
	const title = "a".repeat(TITLE_MAX);
	assert.equal(graphemes(title).length, TITLE_MAX);
	assert.equal(titleOf(title), title);
	assert.equal(graphemes(titleOf(title)).length, TITLE_MAX);
});

it("cuts a 41-grapheme title to 39 graphemes and an ellipsis", () => {
	const title = `${"a".repeat(TITLE_MAX)}b`;
	assert.equal(graphemes(title).length, TITLE_MAX + 1);
	const shown = titleOf(title);
	assert.equal(shown, `${"a".repeat(TITLE_MAX - 1)}…`);
	assert.equal(graphemes(shown).length, TITLE_MAX);
});

it("never cuts inside a grapheme", () => {
	for (const grapheme of ["👨‍👩‍👧‍👦", "🇳🇱", "e\u0301"]) {
		const title = `${"a".repeat(TITLE_MAX - 2)}${grapheme}bc`;
		assert.equal(graphemes(title).length, TITLE_MAX + 1, grapheme);
		const shown = titleOf(title);
		assert.equal(shown, `${"a".repeat(TITLE_MAX - 2)}${grapheme}…`, grapheme);
		assert.equal(graphemes(shown).length, TITLE_MAX, grapheme);
	}
});

it("leaves no space before the ellipsis where the cut lands on a space", () => {
	const title = `${"a".repeat(TITLE_MAX - 2)} bb`;
	assert.equal(graphemes(title).length, TITLE_MAX + 1);
	assert.equal(titleOf(title), `${"a".repeat(TITLE_MAX - 2)}…`);
});

it("collapses whitespace and control characters to one space", () => {
	assert.equal(titleOf("  Fix\u0000the\t\n  roof \u0007 "), "Fix the roof");
	assert.equal(titleOf("a\u00a0\u2003b"), "a b");
});

it("calls an empty, blank or stand-in title Untitled session but keeps Session 2", () => {
	assert.equal(titleOf(""), "Untitled session");
	assert.equal(titleOf(" \t\n"), "Untitled session");
	assert.equal(titleOf("Session"), "Untitled session");
	assert.equal(titleOf(" \tSession\n "), "Untitled session");
	assert.equal(titleOf("Session 2"), "Session 2");
});

it("writes each kind's payload with only title, body and session", () => {
	const kinds: readonly (readonly [AlertKind, string])[] = [
		["finished", "Finished"],
		["needs_input", "Needs your input"],
		["failed", "Failed"],
	];
	for (const [kind, body] of kinds) {
		const parsed = JSON.parse(alertPayload(kind, SESSION, "  Fix\t the roof  ")) as Record<string, unknown>;
		assert.deepEqual(parsed, { title: "Fix the roof", body, session: SESSION });
		assert.deepEqual(Object.keys(parsed).sort(), ["body", "session", "title"]);
	}
});
