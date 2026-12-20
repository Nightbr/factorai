import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

/** The guide, in the order a new user meets things (roadmap item 39 (#10)). */
const sidebars: SidebarsConfig = {
	guide: [
		'installation',
		'first-run',
		'agents',
		'projects',
		'sessions',
		'notifications',
		'routines',
		{
			type: 'category',
			label: 'Files',
			link: { type: 'doc', id: 'files/index' },
			items: ['files/changes', 'files/graph'],
		},
		'terminal',
		{
			type: 'category',
			label: 'Advanced',
			items: ['advanced/profiles', 'advanced/worktrees', 'advanced/keyboard-shortcuts'],
		},
		'troubleshooting',
		'changelog',
	],
};

export default sidebars;
