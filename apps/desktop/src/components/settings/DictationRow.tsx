import { Button, SettingRow } from '@factorai/ui';
import { useSpeechModel } from '@hooks/useSpeechModel';
import { formatBytes } from '@lib/format';

/**
 * The speech model (F11, F35). **It writes as you click**: a download does not
 * wait for Save, and Cancel in the footer could not undo one.
 */
export function DictationRow() {
	const { status, failure, progress, download, cancelDownload, remove } = useSpeechModel();
	if (!status) return null;
	const size = formatBytes(status.sizeBytes);
	return (
		<SettingRow
			label="Dictation"
			description={
				status.unsupported ??
				'Speak a message in Chat instead of typing it. The speech model runs on this computer and nothing you say leaves it. Model: NVIDIA Parakeet TDT 0.6B v3 (CC BY 4.0), from huggingface.co.'
			}
		>
			{!status.unsupported && (
				<div className="flex items-center gap-2 text-xs">
					{failure && (
						<span role="alert" className="max-w-56 text-destructive">
							{failure}
						</span>
					)}
					{status.model === 'missing' && (
						<Button variant="outline" size="sm" onClick={() => void download()}>
							Download ({size})
						</Button>
					)}
					{status.model === 'downloading' && (
						<>
							<span role="status" className="tabular-nums text-muted-foreground">
								Downloading… {progress}%
							</span>
							<Button variant="outline" size="sm" onClick={() => void cancelDownload()}>
								Cancel
							</Button>
						</>
					)}
					{status.model === 'ready' && (
						<Button variant="outline" size="sm" onClick={() => void remove()}>
							Delete model ({size})
						</Button>
					)}
				</div>
			)}
		</SettingRow>
	);
}
