// Where a test may be sent: the endpoint's URL, the addresses taken as public, and the lookup every connection goes
// through. No case asks a real resolver.
import assert from "node:assert/strict";
import type { LookupAddress, LookupOptions } from "node:dns";
import { it } from "node:test";
import { type Address, EndpointError, endpointOf, isPublicAddress, publicLookup } from "../endpoint.ts";

const PUBLIC: Address = { address: "142.250.74.74", family: 4 };
const PUBLIC_6: Address = { address: "2a00:1450:4001:82a::200a", family: 6 };

const refused = (endpoint: string) => assert.throws(() => endpointOf(endpoint), EndpointError, endpoint);

it("takes the push services' endpoints and a public address", () => {
	for (const endpoint of [
		"https://fcm.googleapis.com/fcm/send/abc:def",
		"https://updates.push.services.mozilla.com/wpush/v2/abc",
		"https://web.push.apple.com/abc?x=1",
		"https://fcm.googleapis.com:443/fcm/send/abc",
		"https://142.250.74.74/push",
		"https://[2a00:1450:4001:82a::200a]/push",
	])
		assert.equal(endpointOf(endpoint).protocol, "https:");
});

it("refuses what is no plain https URL on port 443", () => {
	refused("fcm.googleapis.com/fcm/send/abc");
	refused("/x/web-push/test");
	refused("");
	refused("http://fcm.googleapis.com/fcm/send/abc");
	refused("ftp://fcm.googleapis.com/abc");
	refused("https://user@fcm.googleapis.com/abc");
	refused("https://user:secret@fcm.googleapis.com/abc");
	refused("https://fcm.googleapis.com/abc#part");
	refused("https://fcm.googleapis.com/abc#");
	refused("https://fcm.googleapis.com:8443/abc");
	refused(`https://fcm.googleapis.com/${"a".repeat(2048)}`);
});

it("refuses this machine's and private networks' addresses, however they are written", () => {
	for (const host of [
		"127.0.0.1",
		"2130706433",
		"0x7f.1",
		"0177.0.0.1",
		"0.0.0.0",
		"10.1.2.3",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"100.100.100.100",
		"[::1]",
		"[::]",
		"[fe80::1]",
		"[fd7a:115c:a1e0::1]",
		"[::ffff:127.0.0.1]",
		"[::ffff:10.0.0.1]",
	])
		refused(`https://${host}/push`);
});

it("refuses internal names, also with a final dot or in capitals", () => {
	for (const host of [
		"localhost",
		"LOCALHOST",
		"localhost.",
		"pi.localhost",
		"printer.local",
		"printer.local.",
		"metadata.google.internal",
		"nas.home.arpa",
		"pi.tail1234.ts.net",
		"intranet",
	])
		refused(`https://${host}/push`);
	// Only whole labels count.
	assert.equal(endpointOf("https://push.notlocal/x").hostname, "push.notlocal");
});

it("refuses a host web-push's own parser would cut to a private address", () => {
	for (const mark of [";", "'", '"', "`", "{", "*", ",", "_"]) refused(`https://127.0.0.1${mark}push.example.com/x`);
});

it("tells public addresses from every other range", () => {
	for (const address of [
		"8.8.8.8",
		"100.63.255.255",
		"100.128.0.0",
		"172.15.255.255",
		"172.32.0.0",
		"223.255.255.255",
		"2a00:1450:4001:82a::200a",
		"2607:f8b0::1",
	])
		assert.equal(isPublicAddress(address), true, address);
	for (const address of [
		"0.0.0.0",
		"0.1.2.3",
		"10.0.0.0",
		"100.64.0.0",
		"100.127.255.255",
		"127.255.255.255",
		"169.254.0.1",
		"172.16.0.0",
		"172.31.255.255",
		"192.0.0.1",
		"192.0.2.1",
		"192.168.255.255",
		"198.18.0.1",
		"198.51.100.1",
		"203.0.113.1",
		"224.0.0.1",
		"239.255.255.255",
		"240.0.0.1",
		"255.255.255.255",
		"::",
		"::1",
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
		"::ffff:100.64.0.1",
		"::ffff:8.8.8.8",
		"64:ff9b::a00:1",
		"fc00::1",
		"fd7a:115c:a1e0::1",
		"fe80::1",
		"fe80::1%eth0",
		"febf::1",
		"fec0::1",
		"ff02::1",
		"2001::1",
		"2001:db8::1",
		"2002:7f00:1::",
		"3fff::1",
		"4000::1",
		"fcm.googleapis.com",
		"",
	])
		assert.equal(isPublicAddress(address), false, address);
});

/** What `publicLookup` answers a connection for a name that resolves to `addresses`. */
function looked(addresses: readonly Address[], options: LookupOptions): Promise<string | LookupAddress[]> {
	return new Promise((resolve, reject) => {
		publicLookup(async () => addresses)("push.example.com", options, (error, answer) => {
			if (error === null) resolve(answer);
			else reject(error);
		});
	});
}

it("answers a connection the public addresses of a name, in the form it asks for", async () => {
	assert.deepEqual(await looked([PUBLIC, PUBLIC_6], { all: true }), [PUBLIC, PUBLIC_6]);
	assert.deepEqual(await looked([PUBLIC, PUBLIC_6], { all: true, family: 6 }), [PUBLIC_6]);
	assert.equal(await looked([PUBLIC, PUBLIC_6], {}), PUBLIC.address);
	assert.equal(await looked([PUBLIC, PUBLIC_6], { family: 6 }), PUBLIC_6.address);
});

it("refuses a connection to a name with any address that is not public, or with none", async () => {
	for (const [address, family] of [
		["127.0.0.1", 4],
		["192.168.1.1", 4],
		["100.100.100.100", 4],
		["::1", 6],
		["::ffff:10.0.0.1", 6],
		["fd7a:115c:a1e0::1", 6],
	] as const) {
		await assert.rejects(looked([{ address, family }], { all: true }), EndpointError, address);
		await assert.rejects(looked([PUBLIC, { address, family }], { all: true }), EndpointError, address);
		await assert.rejects(looked([PUBLIC, { address, family }], {}), EndpointError, address);
	}
	await assert.rejects(looked([], { all: true }), EndpointError);
	await assert.rejects(looked([PUBLIC], { all: true, family: 6 }), EndpointError);
});

it("hands a resolver's own failure on", async () => {
	const failure = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
	const lookup = publicLookup(async () => {
		throw failure;
	});
	const error = await new Promise((resolve) => lookup("push.example.com", { all: true }, resolve));
	assert.equal(error, failure);
});
