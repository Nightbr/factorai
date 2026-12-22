import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
// Walk only names returned by the tree. Never turn free-form prompt text
// into an arbitrary list_dir call, even for an absolute path or a symlink.
export async function chatDirectory(client: QueryClient, root: string, prefix: string) {
	let path = root;
	for (const segment of [...prefix.split('/').filter(Boolean), null]) {
		const listing = await client.fetchQuery({
			queryKey: queryKeys.dir(path),
			queryFn: () => cmd.listDir(path, root),
			staleTime: 15_000,
			retry: false,
		});
		if (segment === null) return listing.entries.filter((e) => !e.symlinkOutsideRoot);
		const child = listing.entries.find(
			(e) => e.isDir && !e.symlinkOutsideRoot && e.name === segment,
		);
		if (!child) return [];
		path = child.path;
	}
	return [];
}
