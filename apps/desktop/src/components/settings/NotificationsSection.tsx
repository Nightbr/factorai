import { Button, SettingRow, Switch } from '@factorai/ui';
import { useState } from 'react';
import { formatError } from '@lib/errors';
import { isMacOS } from '@lib/platform';
import {
	kindSwitch,
	NOTIFICATION_KINDS,
	type NotificationKindOverrides,
	withKindSwitch,
} from '@lib/notifications';
import { sendDesktopNotification } from '@lib/tauri';

interface NotificationsSectionProps {
	/** The master switch. */
	enabled: boolean;
	kinds: NotificationKindOverrides;
	onEnabled: (enabled: boolean) => void;
	onKinds: (kinds: NotificationKindOverrides) => void;
}

/** What the test button last did. `sent` means handed to the OS, which is all
 *  the app can know (F31). */
type TestResult = { ok: true } | { ok: false; reason: string } | null;

/**
 * Settings › Notifications (F11, F31): a master switch, one switch per kind of
 * notification, and a way to find out whether the OS shows our banners at all.
 *
 * **The kind rows are drawn from `NOTIFICATION_KINDS`**, so a notification
 * added to that table has its switch here without this file changing.
 *
 * **The kinds stay set while the master is off**, and are disabled rather than
 * hidden: turning notifications back on should bring back the choice you had
 * made, and a row that vanishes cannot say what it will be when it returns.
 *
 * **The test button is the answer to a declined permission.** macOS asks once,
 * at the first banner, and after a "Don't Allow" it drops every later one
 * without telling the sender, while the plugin reports the permission as
 * granted on every desktop. So the app cannot show a "blocked" state that would
 * be true; what it can do is let you send one and say where the OS keeps the
 * switch when nothing appears. It sends now, not on Save, and regardless of the
 * switches above: it tests the road, not the rules.
 */
export function NotificationsSection({
	enabled,
	kinds,
	onEnabled,
	onKinds,
}: NotificationsSectionProps) {
	const [result, setResult] = useState<TestResult>(null);
	const [sending, setSending] = useState(false);

	async function sendTest() {
		setSending(true);
		try {
			await sendDesktopNotification({
				title: 'factorai',
				body: 'Notifications are working.',
				target: null,
			});
			setResult({ ok: true });
		} catch (e) {
			setResult({ ok: false, reason: formatError(e) });
		} finally {
			setSending(false);
		}
	}

	return (
		<div className="divide-y divide-border">
			<SettingRow
				label="Desktop notifications"
				htmlFor="settings-notify-enabled"
				description="A banner when something you are not looking at changes. Never for the session on screen while factorai has focus. Changes that arrive together share one banner."
			>
				<Switch
					id="settings-notify-enabled"
					data-testid="settings-notify-enabled"
					checked={enabled}
					onCheckedChange={onEnabled}
				/>
			</SettingRow>
			{NOTIFICATION_KINDS.map(({ id, label, description }) => (
				<SettingRow
					key={id}
					label={label}
					htmlFor={`settings-notify-${id}`}
					description={description}
				>
					<Switch
						id={`settings-notify-${id}`}
						data-testid={`settings-notify-${id}`}
						disabled={!enabled}
						checked={kindSwitch(kinds, id)}
						onCheckedChange={(on) => onKinds(withKindSwitch(kinds, id, on))}
					/>
				</SettingRow>
			))}
			<SettingRow
				label="Send a test notification"
				description={
					isMacOS()
						? 'No banner? Allow factorai in System Settings › Notifications. macOS asks once, at the first notification, and shows nothing after a refusal.'
						: 'No banner? Check that your desktop’s notification settings allow factorai and that Do Not Disturb is off.'
				}
			>
				<div className="flex flex-col items-end gap-1">
					<Button
						variant="outline"
						size="sm"
						data-testid="settings-notify-test"
						disabled={sending}
						onClick={() => void sendTest()}
					>
						Send test
					</Button>
					{result && (
						<p
							data-testid="settings-notify-test-result"
							role="status"
							className={`max-w-48 text-right text-xs ${result.ok ? 'text-muted-foreground' : 'text-destructive'}`}
						>
							{result.ok ? 'Sent to your desktop.' : `Could not send: ${result.reason}`}
						</p>
					)}
				</div>
			</SettingRow>
		</div>
	);
}
