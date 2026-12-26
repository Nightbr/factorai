import {
	Button,
	cn,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	SettingRow,
	Switch,
} from '@factorai/ui';
import type { SpeechModelStatus } from '@factorai/types';
import { useQuery } from '@tanstack/react-query';
import { Circle, CircleDot } from 'lucide-react';
import { useMemo } from 'react';
import { useDictationStatus, useSpeechModel } from '@hooks/useSpeechModel';
import { SPEECH_MODELS, whisperLanguages } from '@lib/dictation';
import { formatBytes } from '@lib/format';
import { displayChord, mergeKeymap } from '@lib/keymap';
import { platform as currentPlatform } from '@lib/platform';
import { queryKeys } from '@lib/queryKeys';
import type { SettingsValues } from '@lib/settingsDraft';
import { cmd } from '@lib/tauri';

/** A select has no empty value, so "none chosen" needs a name. */
const UNSET = 'unset';

interface DictationSectionProps {
	values: SettingsValues;
	onChange: <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => void;
	onEditShortcut: () => void;
}

/**
 * Settings › Dictation (F11, F35). The choices wait for Save like any other. A
 * model's download and deletion do not, and Cancel could not undo them.
 *
 * Switched off, the rows keep their values and are disabled. Deleting a model
 * is not: that is when its disk space is wanted back.
 */
export function DictationSection({ values, onChange, onEditShortcut }: DictationSectionProps) {
	const status = useDictationStatus();
	const languages = useMemo(() => whisperLanguages(), []);
	const microphones = useQuery({
		queryKey: queryKeys.microphones(),
		queryFn: cmd.dictationMicrophones,
		staleTime: 0,
		retry: false,
	});
	if (!status) return null;

	const { dictationMicrophone: microphone, dictationModel: chosen } = values;
	const found = microphones.data ?? [];
	const unplugged = microphone && !found.some((m) => m.id === microphone.id) ? microphone : null;
	const hotkey = mergeKeymap(values.keymapOverrides).dictate;
	const off = !values.dictationEnabled;
	const detects = chosen === 'parakeet';

	const enable = (
		<SettingRow
			label="Dictation"
			htmlFor="settings-dictation-enabled"
			description={
				status.unsupported ??
				'Speak a message in Chat instead of typing it. Your voice stays on this computer.'
			}
		>
			<Switch
				id="settings-dictation-enabled"
				disabled={status.unsupported !== null}
				checked={!off && status.unsupported === null}
				onCheckedChange={(on) => onChange('dictationEnabled', on)}
			/>
		</SettingRow>
	);
	if (status.unsupported) return enable;

	return (
		<div className="divide-y divide-border">
			{enable}
			<SettingRow
				label="Shortcut"
				description="Tap it to start and again to stop, or hold it while you speak."
			>
				<div className="flex items-center gap-2">
					<span data-testid="settings-dictation-shortcut" className="font-mono text-xs">
						{hotkey ? displayChord('dictate', hotkey, currentPlatform()) : 'Unbound'}
					</span>
					<Button
						variant="outline"
						size="sm"
						aria-label="Edit the dictation shortcut"
						disabled={off}
						onClick={onEditShortcut}
					>
						Edit
					</Button>
				</div>
			</SettingRow>
			<SettingRow
				label="Microphone"
				htmlFor="settings-dictation-microphone"
				description={
					unplugged && !microphones.isPending
						? `${unplugged.name} is not connected, so the system default is used until it is.`
						: undefined
				}
			>
				<Select
					disabled={off}
					value={microphone?.id ?? UNSET}
					onOpenChange={(open) => open && void microphones.refetch()}
					onValueChange={(id) =>
						onChange(
							'dictationMicrophone',
							[...found, microphone].find((m) => m?.id === id) ?? null,
						)
					}
				>
					<SelectTrigger id="settings-dictation-microphone" className="w-56">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={UNSET}>System default</SelectItem>
						{[...found, ...(unplugged ? [unplugged] : [])].map(({ id, name }) => (
							<SelectItem key={id} value={id}>
								{name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</SettingRow>
			<SettingRow
				stacked
				label="Speech model"
				description="Runs on this computer. Downloaded once, from huggingface.co."
			>
				<div role="radiogroup" aria-label="Speech model" className="space-y-1.5">
					{status.models.map((model, at) => (
						<SpeechModelRow
							key={model.id}
							model={model}
							chosen={model.id === chosen}
							disabled={off}
							onChoose={() => onChange('dictationModel', model.id)}
							onStep={(step) => {
								const count = status.models.length;
								const next = status.models[(at + step + count) % count];
								if (!next) return;
								onChange('dictationModel', next.id);
								document.getElementById(radioId(next))?.focus();
							}}
						/>
					))}
				</div>
			</SettingRow>
			<SettingRow
				label="Language"
				htmlFor="settings-dictation-language"
				description={
					detects
						? 'Parakeet tells its languages apart by itself, and takes no hint.'
						: 'Whisper tells the language by itself. Choose yours if it gets it wrong.'
				}
			>
				<Select
					disabled={off || detects}
					value={detects ? UNSET : (values.dictationLanguage ?? UNSET)}
					onValueChange={(code) => onChange('dictationLanguage', code === UNSET ? null : code)}
				>
					<SelectTrigger id="settings-dictation-language" className="w-56">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={UNSET}>Detect automatically</SelectItem>
						{languages.map(({ code, name }) => (
							<SelectItem key={code} value={code}>
								{name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</SettingRow>
		</div>
	);
}

const radioId = (model: SpeechModelStatus) => `settings-dictation-model-${model.id}`;

const STEPS: Record<string, number> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };

interface SpeechModelRowProps {
	model: SpeechModelStatus;
	chosen: boolean;
	disabled: boolean;
	onChoose: () => void;
	/** An arrow key: the choice moves by this many rows. */
	onStep: (step: number) => void;
}

function SpeechModelRow({ model, chosen, disabled, onChoose, onStep }: SpeechModelRowProps) {
	const { failure, progress, download, cancelDownload, remove } = useSpeechModel(model.id);
	const { name, about } = SPEECH_MODELS[model.id];
	const size = formatBytes(model.sizeBytes);
	const Mark = chosen ? CircleDot : Circle;
	return (
		<div
			className={cn(
				'flex items-center gap-3 rounded-md border pr-2',
				chosen ? 'border-primary/70 bg-primary/5' : 'border-border',
			)}
		>
			<Button
				id={radioId(model)}
				variant="ghost"
				role="radio"
				aria-checked={chosen}
				aria-label={name}
				tabIndex={chosen ? 0 : -1}
				disabled={disabled}
				className="h-auto min-w-0 flex-1 justify-start gap-2.5 whitespace-normal px-3 py-2 text-left hover:bg-transparent hover:text-foreground"
				onClick={onChoose}
				onKeyDown={(e) => {
					const step = STEPS[e.key];
					if (!step) return;
					e.preventDefault();
					onStep(step);
				}}
			>
				<Mark className={chosen ? 'text-primary' : 'text-muted-foreground'} />
				<span className="min-w-0 space-y-0.5">
					<span className="block font-normal text-sm">{name}</span>
					<span className="block font-normal text-muted-foreground text-xs">{about}</span>
					{failure && (
						<span role="alert" className="block font-normal text-destructive text-xs">
							{failure}
						</span>
					)}
				</span>
			</Button>
			{model.state === 'missing' && (
				<Button
					variant="outline"
					size="sm"
					aria-label={`Download ${name} (${size})`}
					disabled={disabled}
					onClick={() => void download()}
				>
					Download ({size})
				</Button>
			)}
			{model.state === 'downloading' && (
				<>
					<span role="status" className="text-muted-foreground text-xs tabular-nums">
						Downloading… {progress}%
					</span>
					<Button
						variant="outline"
						size="sm"
						aria-label={`Cancel downloading ${name}`}
						onClick={() => void cancelDownload()}
					>
						Cancel
					</Button>
				</>
			)}
			{model.state === 'ready' && (
				<Button
					variant="outline"
					size="sm"
					aria-label={`Delete ${name} (${size})`}
					onClick={() => void remove()}
				>
					Delete ({size})
				</Button>
			)}
		</div>
	);
}
