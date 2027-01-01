// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightImageZoom from 'starlight-image-zoom';
import { unified } from '@astrojs/markdown-remark';
import { remarkScreenshotSize } from './src/plugins/screenshot-size.mjs';

// Actual Bench documentation site.
// Published as a GitHub Pages project site, so it is served under a base path.
// https://astro.build/config
// Served under a base path, and the redirect targets below have to carry it:
// Astro applies the base to the routes it generates, but the destination is
// written out verbatim.
const base = process.env.DOCS_BASE ?? '/actual-bench';

export default defineConfig({
	site: 'https://x-rous.github.io',
	base,
	markdown: {
		// starlight-image-zoom cannot hook Astro 7's default Markdown processor
		// yet, and fails the build outright. This is the processor Astro used
		// before, and the one the plugin supports.
		processor: unified(),
		remarkPlugins: [remarkScreenshotSize],
	},
	image: {
		// Astro re-encodes every image it processes, and its default for WebP is
		// lossy quality 80. On screenshots that is the wrong trade: the pages are
		// full of 1px table borders, hairline bars and small numerals, and lossy
		// encoding is worst exactly on hard edges against flat colour. The
		// documentation is a place people go to read a UI they cannot see yet, so
		// the bytes are worth it.
		service: {
			entrypoint: 'astro/assets/services/sharp',
			config: { quality: 100 },
		},
	},
	vite: {
		server: {
			// Dev-only: allow a reverse-proxy host (e.g. code-server) when set.
			// Unset in normal builds, so default behavior is unchanged.
			allowedHosts: process.env.DOCS_ALLOWED_HOST ? [process.env.DOCS_ALLOWED_HOST] : [],
		},
	},
	// Every page this restructure moved keeps its old address working: these
	// URLs are in released notes, issues and other people's bookmarks.
	redirects: {
		'/user-guide/managing-your-data': `${base}/getting-started/editing-and-saving/`,
		'/user-guide/budget-file-tools': `${base}/user-guide/budget-file-health/`,
		'/user-guide/bundle-export-import': `${base}/getting-started/bundle-export-import/`,
	},
	integrations: [
		starlight({
			plugins: [starlightImageZoom()],
			title: 'Actual Bench',
			description:
				'Documentation for Actual Bench, which turns your Actual Budget data into a complete picture of your financial life.',
			logo: {
				src: './src/assets/actual-bench-logo.png',
				alt: 'Actual Bench',
				replacesTitle: true,
			},
			favicon: '/favicon.png',
			social: [
				{ icon: 'github', label: 'GitHub', href: 'https://github.com/x-rous/actual-bench' },
			],
			editLink: {
				baseUrl: 'https://github.com/x-rous/actual-bench/edit/main/docs-site/',
			},
			// The sidebar mirrors the app's own left navigation — same groups, same
			// order, same names. A reader looking at "Payee Cleanup" in the app
			// should find "Payee Cleanup" here, not a workflow title invented for
			// the documentation. Task-shaped entry points ("plan a full year",
			// "reconcile a statement") live on the home page, where someone with a
			// job in mind starts, rather than as a second scheme competing with
			// this one.
			sidebar: [
				{
					label: 'Start Here',
					items: [
						{ label: 'What Actual Bench adds', link: '/getting-started/introduction/' },
						{ label: 'Install Actual Bench', link: '/getting-started/installation/' },
						{ label: 'Connect to a budget', link: '/getting-started/connecting/' },
						{ label: 'Work safely', link: '/getting-started/core-concepts/' },
						{ label: 'Privacy & your data', link: '/privacy/' },
						{ label: 'Editing, review and save', link: '/getting-started/editing-and-saving/' },
						{ label: 'Overview', link: '/getting-started/budget-overview/' },
						{ label: 'Bundle Export / Import', link: '/getting-started/bundle-export-import/' },
					],
				},
				{
					label: 'Budget Setup',
					items: [
						{ label: 'Accounts', link: '/user-guide/accounts/' },
						{ label: 'Categories', link: '/user-guide/categories/' },
						{ label: 'Payees', link: '/user-guide/payees/' },
						{ label: 'Tags', link: '/user-guide/tags/' },
						{ label: 'Rules', link: '/user-guide/rules/' },
						{ label: 'Schedules', link: '/user-guide/schedules/' },
					],
				},
				{
					label: 'Financial Management',
					items: [
						{ label: 'Financial Insights', link: '/user-guide/financial-insights/' },
						{ label: 'AI Assistant', link: '/user-guide/assistant/' },
						{ label: 'Connect AI apps (MCP)', link: '/user-guide/mcp-server/' },
						{ label: 'Budget Cockpit', link: '/user-guide/budget-management/' },
						{ label: 'Cashflow Planning', link: '/user-guide/cashflow-planning/' },
						{ label: 'Credit Cards', link: '/user-guide/credit-cards/' },
						{ label: 'Assets', link: '/user-guide/asset-registry/' },
						{ label: 'Loans', link: '/user-guide/assets-debt/' },
						{ label: 'Bank Reconciliation', link: '/user-guide/bank-reconciliation/' },
						{ label: 'How Matching Works', link: '/user-guide/reconciliation-matching/' },
						{ label: 'Transactions', link: '/user-guide/transactions/' },
						{ label: 'Monthly Close', link: '/user-guide/monthly-close/' },
					],
				},
				{
					label: 'Sync & Automations',
					items: [
						{ label: 'Cross Budget Sync', link: '/user-guide/budget-sync/' },
						{ label: 'Backups', link: '/user-guide/backups/' },
						{ label: 'Automations', link: '/user-guide/automations/' },
						{ label: 'Exchange Rates', link: '/user-guide/fx-rates/' },
						{ label: 'Bank Sync', link: '/user-guide/bank-sync/' },
					],
				},
				{
					label: 'Analyze & Cleanup',
					items: [
						{ label: 'ActualQL Queries', link: '/user-guide/actualql/' },
						{ label: 'Payee Cleanup', link: '/user-guide/payee-cleanup/' },
						{ label: 'Rule Diagnostics', link: '/user-guide/rule-diagnostics/' },
						{ label: 'Budget File Health', link: '/user-guide/budget-file-health/' },
						{ label: 'Data Browser', link: '/user-guide/data-browser/' },
					],
				},
				{
					label: 'For Self-hosters',
					items: [
						{ label: 'Deployment', link: '/administration/deployment/' },
						{ label: 'Desktop app', link: '/administration/desktop-app/' },
						{ label: 'Deploy on Fly.io', link: '/administration/fly-io/' },
						{ label: 'Configuration', link: '/administration/configuration/' },
						{ label: 'Upgrades & backups', link: '/administration/upgrading-and-backups/' },
						{ label: 'App Health', link: '/administration/app-health/' },
					],
				},
				{
					label: 'Help',
					items: [
						{ label: 'Troubleshooting', link: '/help/troubleshooting/' },
						{ label: 'Known limitations', link: '/help/known-limitations/' },
						{ label: 'Glossary', link: '/help/glossary/' },
						{ label: 'Contributing', link: '/contributing/' },
					],
				},
			],
		}),
	],
});
