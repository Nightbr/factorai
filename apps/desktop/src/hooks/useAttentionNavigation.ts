import type { PaletteItems, Project, SessionSummary, UnreadSession } from '@factorai/types';
import { toast } from '@factorai/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useOpenReply } from '@components/session/UnreadReply';
import { type AttentionTarget, nextAttention, rankAttention } from '@lib/attention';
import { queryKeys } from '@lib/queryKeys';
import { useTerminalStore } from '@store/terminalStore';

declare module '@tanstack/react-router' {
	interface HistoryState {
		attentionVisit?: { id: string; terminalId: string; epoch: number };
	}
}

/** Read the same sources as the empty palette, at invocation time. No
 *  subscription on the whole shell and no history fetch for a keypress. */
export function useAttentionNavigation() {
	const client = useQueryClient();
	const navigate = useNavigate();
	const { sessionId } = useParams({ strict: false }) as { sessionId?: string };
	const openReply = useOpenReply();

	function targets() {
		return rankAttention(
			useTerminalStore.getState(),
			client.getQueryData<UnreadSession[]>(queryKeys.unread()) ?? [],
			client.getQueryData<Project[]>(queryKeys.projects()) ?? [],
		);
	}

	function visit(target: AttentionTarget, label?: string) {
		const { id, projectId, terminalId, reply, failure } = target;
		const state = useTerminalStore.getState();
		if (terminalId) {
			void navigate({
				to: '/projects/$projectId/sessions/$sessionId',
				params: { projectId, sessionId: id },
				state: { attentionVisit: { id, terminalId, epoch: state.restartEpoch[id] ?? 0 } },
			});
			return;
		}
		const title =
			label ??
			client.getQueryData<SessionSummary[]>(queryKeys.sessions(projectId))?.find((s) => s.id === id)
				?.title ??
			client.getQueryData<PaletteItems>(queryKeys.paletteItems())?.sessions.find((s) => s.id === id)
				?.title ??
			state.routineBySession[id]?.routineName;
		openReply({
			title: title || id.slice(0, 8),
			activity: reply,
			exit: failure ? { id, failure } : undefined,
		});
	}

	function jump() {
		if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
		const next = nextAttention(targets(), sessionId);
		if (next) visit(next);
		else toast('No other sessions need attention', { id: 'next-attention' });
	}

	function select(row: AttentionTarget, label: string) {
		const target = targets().find((t) => t.id === row.id && t.terminalId === row.terminalId);
		if (target) visit(target, label);
		else toast('This session no longer needs attention', { id: 'next-attention' });
	}

	return { jump, select };
}
