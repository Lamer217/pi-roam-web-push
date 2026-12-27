// Where a test may be sent. A push endpoint is a URL a browser hands over, so the server would connect wherever a
// signed-in person says: only public https addresses are taken, judged on the URL (`endpointOf`) and again on what its
// name resolves to at the connection itself (`publicAgent`), so a name that changes its answer reaches nothing private.

import { lookup } from "node:dns/promises";
import { Agent } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { ENDPOINT_MAX } from "./contract.ts";

/** An endpoint the server doesn't send to; its message is safe to show (it never holds the endpoint's path). */
export class EndpointError extends Error {
	override readonly name = "EndpointError";
}

/** Names of this machine or a private network, whatever they resolve to (`ts.net`: Tailscale's MagicDNS). */
const INTERNAL_NAMES = ["localhost", "local", "internal", "home.arpa", "ts.net"];

/** `text` as an endpoint the server may send to; throws `EndpointError`. Resolves no name. */
export function endpointOf(text: string): URL {
	if (text.length > ENDPOINT_MAX) throw new EndpointError("The push endpoint is too long.");
	const url = URL.parse(text);
	if (url === null) throw new EndpointError("The push endpoint is not a URL.");
	if (url.protocol !== "https:") throw new EndpointError("The push endpoint must be https.");
	if (url.username !== "" || url.password !== "") throw new EndpointError("The push endpoint must hold no sign-in.");
	if (text.includes("#")) throw new EndpointError("The push endpoint must hold no fragment.");
	// The parser drops https's own port 443.
	if (url.port !== "") throw new EndpointError("The push endpoint must use port 443.");
	// The parser writes every form of an IPv4 address (hex, octal, one number) dotted, and IPv6 in brackets.
	const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (isIP(host) !== 0) {
		if (!isPublicAddress(host)) throw new EndpointError("The push endpoint is not a public address.");
	} else if (!host.includes(".") || INTERNAL_NAMES.some((name) => host === name || host.endsWith(`.${name}`))) {
		throw new EndpointError("The push endpoint is not a public host name.");
	} else if (!/^[a-z0-9.-]+$/.test(host)) {
		// `web-push` parses the URL again with `url.parse`, which ends a host at such a character: `127.0.0.1;a.com`
		// would connect to 127.0.0.1, and a connection to an address asks no `lookup`.
		throw new EndpointError("The push endpoint's host name holds a character it can't have.");
	}
	return url;
}

/** IPv4 ranges that are not public unicast (IANA's special-purpose registry). */
const NOT_PUBLIC_V4 = blockList("ipv4", [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10], // carrier-grade NAT, and Tailscale's addresses
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
]);

/** IPv6's global unicast range. Loopback, link-local, unique-local, multicast, mapped IPv4 and NAT64 are outside it. */
const GLOBAL_V6 = blockList("ipv6", [["2000::", 3]]);

/** The parts of `GLOBAL_V6` that are not public unicast: IETF protocols with Teredo, documentation, 6to4. */
const NOT_PUBLIC_V6 = blockList("ipv6", [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
]);

function blockList(family: "ipv4" | "ipv6", ranges: readonly (readonly [net: string, prefix: number])[]): BlockList {
	const list = new BlockList();
	for (const [net, prefix] of ranges) list.addSubnet(net, prefix, family);
	return list;
}

/** Whether `address` is a public unicast IP address; anything that is no plain address is not. */
export function isPublicAddress(address: string): boolean {
	switch (isIP(address)) {
		case 4:
			return !NOT_PUBLIC_V4.check(address, "ipv4");
		case 6:
			// A zone (`%eth0`) names an interface of this machine.
			return !address.includes("%") && GLOBAL_V6.check(address, "ipv6") && !NOT_PUBLIC_V6.check(address, "ipv6");
		default:
			return false;
	}
}

/** One address a name resolves to. */
export type Address = { readonly address: string; readonly family: number };

/** Every address of a host name. */
export type Resolve = (hostname: string) => Promise<readonly Address[]>;

/** The machine's own resolver, as `node:https` asks it. */
export const systemResolve: Resolve = (hostname) => lookup(hostname, { all: true });

/**
 * A connection's `lookup` that answers `resolve`'s addresses only when every one is public: one private address among
 * them refuses the name.
 */
export function publicLookup(resolve: Resolve): LookupFunction {
	return (hostname, options, callback) => {
		publicAddresses(resolve, hostname, options.family).then(
			(addresses) => {
				if (options.all === true) callback(null, [...addresses]);
				else callback(null, addresses[0]!.address, addresses[0]!.family);
			},
			(error: Error) => callback(error, []),
		);
	};
}

/** The addresses of `hostname`, of `family` where the connection asks for one; at least one. */
async function publicAddresses(
	resolve: Resolve,
	hostname: string,
	family: number | "IPv4" | "IPv6" | undefined,
): Promise<readonly Address[]> {
	const found = await resolve(hostname);
	if (!found.every(({ address }) => isPublicAddress(address)))
		throw new EndpointError("The push endpoint resolves to an address that is not public.");
	const wanted = family === "IPv4" ? 4 : family === "IPv6" ? 6 : (family ?? 0);
	const usable = wanted === 0 ? found : found.filter((each) => each.family === wanted);
	if (usable.length === 0) throw new EndpointError("The push endpoint's host name has no address.");
	return usable;
}

/** An https agent whose every connection to a name goes through `publicLookup`; it keeps no connection. */
export const publicAgent = (resolve: Resolve): Agent => new Agent({ lookup: publicLookup(resolve) });
