// The plugin on the page: the Web Push app, with this device's state, its buttons and the alerts it takes, a row in
// Settings ("This Pi") that opens it, and what runs on every page (`page-hold.tsx`).

import { Button, Container, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { type Context, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	ChatBubbleIcon,
	ErrorLine,
	homePath,
	PiSettings,
	pageHold,
	RowList,
	SwitchRow,
	useAction,
	useLinkHref,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState } from "react";
import { type DeviceSettings, WebPushApp } from "./contract.ts";
import { type DeviceView, disableDevice, enableDevice, readDevice, sendTestToDevice, setAlerts } from "./device.ts";
import { messages } from "./messages.ts";
import { ViewingMark, WebPushHold } from "./page-hold.tsx";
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
	pageHold(self, WebPushHold);
	self.contribute(SessionParts, [{ slot: "header", part: webPushPlugin.id("viewing"), component: ViewingMark }]);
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

/** The alerts' switches, in the order shown. */
const ALERTS = [
	{ setting: "finished", label: "alertFinished", hint: "alertFinishedHint" },
	{ setting: "needsInput", label: "alertNeedsInput", hint: "alertNeedsInputHint" },
	{ setting: "failed", label: "alertFailed", hint: "alertFailedHint" },
] as const;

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

/** This device's state, the buttons it offers, the alerts it takes and how the last send ended; each press reads it again. */
function DevicePanel({ device, refresh }: { readonly device: DeviceView; readonly refresh: () => Promise<void> }) {
	const { t } = useMessages(messages);
	const action = useAction();
	const { facts, status } = device;
	const state = pushStateOf(facts);
	const offers = offersOf(facts);
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	// Pending until the device is read again: a switch writes the others as they are shown.
	const press = (call: (ctx: Context) => Promise<void>) =>
		action.run(async (ctx) => {
			try {
				await call(ctx);
			} finally {
				await refresh();
			}
		});
	return (
		<Stack data-web-push-state={state} gap="small">
			<Heading level={2}>{t(STATE_TEXT[state])}</Heading>
			<Text>{t(offers.disable && state === "off" ? "leftover" : ABOUT_TEXT[state])}</Text>
			<Stack align="center" direction="row" gap="small" wrap="wrap">
				{offers.enable ? (
					<Button
						data-web-push-enable=""
						disabled={action.pending || person === undefined}
						hierarchy="primary"
						onClick={() => person !== undefined && void press((ctx) => enableDevice(person, ctx))}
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
			{state === "on" && status !== undefined ? (
				<AlertSwitches
					disabled={action.pending}
					onChange={(settings) => void press((ctx) => setAlerts(settings, ctx))}
					settings={status.settings}
				/>
			) : null}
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

/** Which alerts this device takes: a switch each, every one written at once. */
function AlertSwitches({
	settings,
	disabled,
	onChange,
}: {
	readonly settings: DeviceSettings;
	readonly disabled: boolean;
	readonly onChange: (settings: DeviceSettings) => void;
}) {
	const { t } = useMessages(messages);
	return (
		<Stack gap="xxSmall">
			<Heading level={3}>{t("alerts")}</Heading>
			<RowList>
				{ALERTS.map(({ setting, label, hint }) => (
					<SwitchRow
						checked={settings[setting]}
						data={{ "data-web-push-alert": setting }}
						description={t(hint)}
						disabled={disabled}
						key={setting}
						label={t(label)}
						onChange={(on) => onChange({ ...settings, [setting]: on })}
					/>
				))}
			</RowList>
		</Stack>
	);
}
