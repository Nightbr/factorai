import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

/** The guide, in the order a new user meets things (roadmap item 39 (#10)). */
const sidebars: SidebarsConfig = {
	guide: [
		'installation',
		'first-run',
		'agents',
		'projects',
		'sessions',
		'chat',
		'routines',
		'terminal',
		'notifications',
		{
			type: 'category',
			label: 'Files',
			items: ['files/browse', 'files/encrypted', 'files/changes', 'files/graph'],
		},
		{
			type: 'category',
			label: 'Advanced',
			items: ['advanced/profiles', 'advanced/worktrees', 'advanced/keyboard-shortcuts'],
		},
		{
			type: 'category',
			label: 'Integrations',
			items: [
				'integrations/pull-requests',
				'integrations/issues',
				'integrations/github',
				'integrations/gitlab',
				'integrations/linear',
			],
		},
		'troubleshooting',
		{
			type: 'category',
			label: 'Changelog',
			link: { type: 'doc', id: 'changelog' },
			items: ['releases/v0-60', 'releases/v0-59', 'releases/v0-58'],
		},
	],
};

export default sidebars;
