// The plugin on the page: the Web Push app, with this device's state and its three buttons, and a row in Settings
// ("This Pi") that opens it.

import { Button, Container, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	ChatBubbleIcon,
	ErrorLine,
	homePath,
	PiSettings,
	useAction,
	useLinkHref,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import { WebPushApp } from "./contract.ts";
import { type DeviceView, disableDevice, enableDevice, readDevice, sendTestToDevice } from "./device.ts";
import { messages } from "./messages.ts";
import { webPushPlugin } from "./plugin.ts";
import { offersOf, pushStateOf } from "./state.ts";

export default defineFacet((_host, self) => {
	appView(self, {
		id: WebPushApp,
		title: messages.message("appTitle"),
		icon: ChatBubbleIcon,
		component: WebPushAppView,
	});
	self.contribute(Translations, messages.translations);
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: webPushPlugin.id("settings"), order: 13, component: WebPushSettingRow },
	]);
});

const STATE_TEXT = {
	unsupported: "stateUnsupported",
	blocked: "stateBlocked",
	off: "stateOff",
	on: "stateOn",
} as const;

const ABOUT_TEXT = {
	unsupported: "aboutUnsupported",
	blocked: "aboutBlocked",
	off: "aboutOff",
	on: "aboutOn",
} as const;

/** This device as last read: at the mount, and at each `refresh`; `undefined` until the first read answered. */
function useDevice(): {
	readonly device: DeviceView | undefined;
	readonly error: string | undefined;
	readonly refresh: () => Promise<void>;
} {
	const { overlap, error } = useAction();
	const [device, setDevice] = useState<DeviceView>();
	const refresh = useCallback(async () => {
		const read = await overlap(readDevice);
		if (read.kind === "done") setDevice(read.value);
	}, [overlap]);
	useEffect(() => void refresh(), [refresh]);
	return { device, error, refresh };
}

/** The "Web Push" row of Settings' "This Pi" group: this device's state, opening the app. */
export function WebPushSettingRow() {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const { device } = useDevice();
	return (
		<ValueRow
			data={{ "data-web-push-settings-row": "" }}
			Icon={ChatBubbleIcon}
			href={href(homePath([], WebPushApp))}
			label={t("appTitle")}
			value={device === undefined ? undefined : t(STATE_TEXT[pushStateOf(device.facts)])}
		/>
	);
}

/** The Web Push app. */
export function WebPushAppView() {
	const { t } = useMessages(messages);
	const { device, error, refresh } = useDevice();
	return (
		<Container>
			<Stack data-web-push-app="" gap="medium">
				<Stack gap="xxSmall">
					<Heading level={1}>{t("appTitle")}</Heading>
					<Text>{t("appDescription")}</Text>
				</Stack>
				{device !== undefined ? (
					<DevicePanel device={device} refresh={refresh} />
				) : error === undefined ? (
					<Text>{t("reading")}</Text>
				) : null}
				<ErrorLine text={error} />
			</Stack>
		</Container>
	);
}

/** This device's state, the buttons it offers and how the last test ended; each press reads the device again. */
function DevicePanel({ device, refresh }: { readonly device: DeviceView; readonly refresh: () => Promise<void> }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const { facts, status } = device;
	const state = pushStateOf(facts);
	const offers = offersOf(facts);
	const press = async (call: typeof enableDevice) => {
		const result = await action.run(call);
		if (result.kind !== "busy") await refresh();
	};
	return (
		<Stack data-web-push-state={state} gap="small">
			<Heading level={2}>{t(STATE_TEXT[state])}</Heading>
			<Text>{t(offers.disable && state === "off" ? "leftover" : ABOUT_TEXT[state])}</Text>
			<Stack align="center" direction="row" gap="small" wrap="wrap">
				{offers.enable ? (
					<Button
						data-web-push-enable=""
						disabled={action.pending}
						hierarchy="primary"
						onClick={() => void press(enableDevice)}
					>
						{t("enable")}
					</Button>
				) : null}
				{offers.send ? (
					<Button
						data-web-push-send=""
						disabled={action.pending}
						hierarchy="primary"
						onClick={() => void press(sendTestToDevice)}
					>
						{t("sendTest")}
					</Button>
				) : null}
				{offers.disable ? (
					<Button
						data-web-push-disable=""
						disabled={action.pending}
						hierarchy="secondary"
						onClick={() => void press(disableDevice)}
					>
						{t("disable")}
					</Button>
				) : null}
			</Stack>
			{status?.lastSentAt != null ? (
				<Text data-web-push-last-sent="">{t("lastSent", status.lastSentAt)}</Text>
			) : null}
			{status?.lastError != null ? (
				<div data-web-push-last-error="">
					<ErrorLine text={t("lastError", status.lastError)} />
				</div>
			) : null}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
