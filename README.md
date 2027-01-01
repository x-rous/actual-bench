<div align="center">

<img src="public/logo.png" alt="Actual Bench" height="72" />

# Actual Bench

**A companion app for Actual Budget.**

Full-year planning, bulk data management, reconciliation, assets, credit cards, loans, financial insights, cashflow planning, an AI assistant, automatic sync & backups,
and diagnostics for your Actual Budget.

**[Try the demo](https://actual-bench-demo.vercel.app) · [Install Actual Bench](#quick-start) · [Read the docs](https://x-rous.github.io/actual-bench/)**

<p>
  <a href="https://github.com/x-rous/actual-bench/releases"><img src="https://img.shields.io/github/v/tag/x-rous/actual-bench?label=version&amp;style=flat-square&amp;cacheSeconds=3600" alt="Latest version" /></a>
  <a href="https://github.com/x-rous/actual-bench/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/x-rous/actual-bench/ci.yml?branch=main&amp;style=flat-square&amp;label=CI&amp;cacheSeconds=3600" alt="CI" /></a>
  <a href="https://hub.docker.com/r/xrous/actual-bench"><img src="https://img.shields.io/docker/pulls/xrous/actual-bench?style=flat-square&amp;label=docker%20pulls&amp;logo=docker&amp;logoColor=white&amp;cacheSeconds=3600" alt="Docker pulls" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License: MIT" /></a>
</p>
<p>
  <a href="https://x-rous.github.io/actual-bench/"><img src="https://img.shields.io/badge/Docs-actual--bench-4169E1?style=flat-square&amp;logo=readthedocs&amp;logoColor=white" alt="Documentation" /></a>
  <a href="https://actual-bench-demo.vercel.app"><img src="https://img.shields.io/badge/Demo-live-40a829?style=flat-square&amp;logo=rocket&amp;logoColor=white" alt="Live demo" /></a>
  <a href="https://github.com/x-rous/actual-bench/releases"><img src="https://img.shields.io/badge/Changelog-releases-orange?style=flat-square" alt="Changelog" /></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/Security-Policy-red?style=flat-square" alt="Security Policy" /></a>
  <a href="PRIVACY.md"><img src="https://img.shields.io/badge/Privacy-No%20telemetry-2ea44f?style=flat-square" alt="Privacy Policy: no telemetry" /></a>
</p>

![A full year of an envelope budget on one screen](docs/readme-images/budget-envelope.png)

</div>

---

## What is Actual Bench?

Actual Bench is a web app that connects to your [Actual Budget](https://github.com/actualbudget/actual)
server. It gives you a workbench to see more at once, explore your finances, make changes in bulk and
investigate the details. Actual Budget remains your home: Bench works on the same budget, beside it.

**[Try the live demo →](https://actual-bench-demo.vercel.app)**
No setup, no account: explore sample household Envelope and Tracking budgets. This is a shared
sandbox, so use sample data only; other visitors may see your changes. The demo resets when its
backend restarts. The interface is hosted on Vercel, with Vercel analytics, and the shared sample data
lives on a Hugging Face backend.

## Privacy & Data Ownership

**Your financial data stays yours.** Actual Bench runs on your own server and reads your budget from
your own Actual server. There is no Actual Bench account and no central service. A self-hosted
installation sends nothing to the Actual Bench project: no financial data, no usage statistics and
no error reports. It has no telemetry, analytics or tracking.

Bench keeps its own settings, plus what you create in it (loans, assets, card details,
reconciliation sessions and so on), in a database on your server. It does not keep a copy of your
budget. Bank statements you import are read in your browser, and the file is never uploaded.
Credentials are held in memory, or encrypted when you choose to save them. The rest is stored
unencrypted, also for a budget that is encrypted in Actual. Deleting the `/data`
volume removes everything Bench has stored.

Apart from your Actual server, Bench makes only two outside requests on its own: an update check to
GitHub, and exchange-rate lookups when you convert between currencies. Neither contains your
financial data. Backups to cloud storage and scheduled syncs happen only if you set them up, and so
does the AI Assistant, which sends the data needed to answer your questions to the AI provider you choose. The
public demo is different: it is a shared sandbox with sample data and uses Vercel Web Analytics.

Read the full **[Privacy Policy](PRIVACY.md)**, or the **[Security Policy](SECURITY.md)** for how
credentials are protected and how to report a vulnerability.

## What Actual Bench adds to Actual Budget

**Advanced budget data management**

- Manage [accounts](https://x-rous.github.io/actual-bench/user-guide/accounts/),
[categories](https://x-rous.github.io/actual-bench/user-guide/categories/),
[payees](https://x-rous.github.io/actual-bench/user-guide/payees/),
[tags](https://x-rous.github.io/actual-bench/user-guide/tags/),
[rules](https://x-rous.github.io/actual-bench/user-guide/rules/) and
[schedules](https://x-rous.github.io/actual-bench/user-guide/schedules/) in one place. Search and
filter your data, edit rows, work in bulk, and import or export CSV files. Check dependencies before
deleting, merge duplicate payees and rules, and build rules with splits, templates and formulas.
Review your changes together before saving.

- Export a budget's structure to a ZIP file and import it into another budget with **[Bundle export / import](https://x-rous.github.io/actual-bench/getting-started/bundle-export-import/)**.
Use it to create a reusable template, set up a new budget, or keep a snapshot before a cleanup.

**Financial management tools**

- **[Budget Cockpit](https://x-rous.github.io/actual-bench/user-guide/budget-management/)** - see twelve months of budget, actuals or balances in one grid, and edit across months with spreadsheet-style selection, copy/paste and fill. Explore details and variances, and open the underlying transactions without leaving the workspace.
- **[Credit Cards](https://x-rous.github.io/actual-bench/user-guide/credit-cards/)** *(Experimental)* - see what you owe, what is due and how much credit is available across your cards. Check bank statements against your Actual transactions, follow payments and interest, and track instalment plans alongside your card history. Bench saves your card settings and review decisions without changing Actual transactions.
- **[Assets](https://x-rous.github.io/actual-bench/user-guide/asset-registry/)** *(Experimental)* - bring property, investments, vehicles and other assets into one view, using your Actual accounts as the ledger. Follow value, capital invested, income, expenses and returns over time; account for shared ownership and depreciation; and link loans to see your equity. Explore the transactions behind the figures and review financial changes before confirming them.
- **[Loans](https://x-rous.github.io/actual-bench/user-guide/assets-debt/)** *(Experimental)* - model rate changes, extra payments, offsets and fees, and see how they affect interest and payoff. Link the loan to Actual to compare the forecast with real payments, review principal and interest splits, and see the equity in linked assets.
- **[Bank Reconciliation](https://x-rous.github.io/actual-bench/user-guide/bank-reconciliation/)** - compare a bank statement with an Actual account to find missing, duplicate or incorrect transactions. Import CSV, TSV, OFX, QFX, QIF or text-based PDF statements, review suggested matches and decide how to resolve differences. Your session is saved so you can return later, and you review the planned changes before applying them.
- **[Financial Insights](https://x-rous.github.io/actual-bench/user-guide/financial-insights/)** *(Experimental)* - one read-only picture of what you own and owe, what came in and went out, and why your cash and wealth changed. Tabs for Summary, Money in & out, Income, Spending, My budget, Investments, Property & assets, Loans & cards, Statements and Progress, with income, spending and change figures opening the real transactions behind them (balances have no transaction list). It reads Actual and never changes it.
- **[AI Assistant](https://x-rous.github.io/actual-bench/user-guide/assistant/)** *(Experimental)* - ask about your budget in your own words, and open the exact data behind every answer. Use OpenRouter, Anthropic, OpenAI or a model on your own computer, such as Ollama. Amounts that don't match your data are pointed out. It can also prepare changes, such as budget amounts, categories or rules: you see every line before and after, take only the transactions you want, and nothing is written until you press Apply. Attach a bank statement to find what is missing, build dashboards in Actual, and use ready-made skills or write your own. It is off until you connect a provider. Bench also has its own [MCP server](https://x-rous.github.io/actual-bench/user-guide/mcp-server/), so Claude, ChatGPT, VS Code and other AI apps can use the same lookups and, if you allow it, suggest or make changes.
- **[Cashflow Planning](https://x-rous.github.io/actual-bench/user-guide/cashflow-planning/)** *(Experimental)* - a month-by-month plan of your cash, years ahead, laid over what Actual recorded: how low your cash gets, when, and whether you reach what you are saving for. Rows follow categories and accounts and forecast from history, your budget, schedules or loan schedules. It reads Actual and never changes it.
- **[Transactions](https://x-rous.github.io/actual-bench/user-guide/transactions/)** *(Experimental)* - the entries of all your accounts in one list, to look through and correct without leaving Bench. Actual's own table stays the best place for everyday entry.
- **[Monthly Close](https://x-rous.github.io/actual-bench/user-guide/monthly-close/)** *(Experimental)* - finish a month in one place. See what still needs attention in your balances, transactions, schedules, budget, cards and loans, go straight to where it can be fixed, let it find the payments you make every month, and keep a record of the month that tells you when something in it changed later. It never changes Actual, and can run a backup once the month is closed.

**Clean up and audit**

- **[Payee Cleanup](https://x-rous.github.io/actual-bench/user-guide/payee-cleanup/)** - review possible duplicate payees, find payees whose bank text needs an assignment rule, and remove unused payees through a staged cleanup plan.
- **[Rule Diagnostics](https://x-rous.github.io/actual-bench/user-guide/rule-diagnostics/)** - reads your rules as a set: what shadows what, what can never fire, what duplicates what. Analysis does not change your budget; fixes you explicitly start use the normal staged Save.
- **[ActualQL](https://x-rous.github.io/actual-bench/user-guide/actualql/)** - run read-only JSON queries against your open budget, starting from built-in examples or writing your own. Explain queries in plain English, inspect results as tables, raw JSON, scalar values or trees, and save useful queries to reuse.
- **[Budget File Health](https://x-rous.github.io/actual-bench/user-guide/budget-file-health/)** and **[Data Browser](https://x-rous.github.io/actual-bench/user-guide/data-browser/)** - open a budget snapshot in your browser, run health checks, and browse its tables directly.

**Sync, backups and automation**

- **[Bank sync](https://x-rous.github.io/actual-bench/user-guide/bank-sync/)** - schedule Actual's existing bank sync to run automatically in the background, even when your browser is closed. See the result for each linked account when you return.
- **[Cross Budget Sync](https://x-rous.github.io/actual-bench/user-guide/budget-sync/)** *(Experimental)* - create reusable flows to copy selected transactions, payees or categories between budget files. Filter and map data, convert currencies using rates managed in [Exchange Rates](https://x-rous.github.io/actual-bench/user-guide/fx-rates/), and preview changes with duplicate protection before applying them. Schedule safe-only syncs and review anything that needs a decision.
- **[Backups](https://x-rous.github.io/actual-bench/user-guide/backups/)** - protect Actual budgets and Bench settings with on-demand or scheduled copies to server folders and S3-compatible storage. Check verification and destination health, set retention, and optionally encrypt backups.
- **[Automations](https://x-rous.github.io/actual-bench/user-guide/automations/)** *(Experimental)* - schedule backups and syncs, and see what ran and whether it succeeded, even with Bench closed.

## Quick start

You need Docker and a running [Actual Budget](https://github.com/actualbudget/actual) server. No
environment variables are required for a basic setup.

```yaml
# docker-compose.yml
services:
  actual-bench:
    image: xrous/actual-bench:latest
    container_name: actual-bench
    ports:
      - "3000:3000"
    volumes:
      - actual-bench-data:/data
    restart: unless-stopped

volumes:
  actual-bench-data:
```

```bash
docker compose up -d
```

Or without a compose file:

```bash
docker run -d --name actual-bench --restart unless-stopped \
  -p 3000:3000 -v actual-bench-data:/data xrous/actual-bench:latest
```

Open `http://localhost:3000`. On a new installation, set an Actual Bench sign-in password, then connect
to your Actual server using its separate credentials. Keep the `/data` volume: it holds Bench's own
settings, backup history and sync state - not a copy of your budget.

You can save encrypted connection credentials for later; **Remember this budget** is selected by
default when saving is available, and you can untick it. Saved connections are encrypted with your
Actual Bench password. Credentials enrolled for automations are encrypted separately with a vault key
Bench generates on first start and keeps in `/data/secrets/vault.key`.

Opening Bench from another machine by IP address (`http://192.168.1.50:3000`) works out of the box,
Direct mode included. Over plain HTTP your Actual server password crosses your network unencrypted,
encrypted budgets can't open in Direct mode, and very large budgets may not fit in the browser's
storage, so HTTPS is recommended. Add `ACTUAL_BENCH_HTTPS: "true"` under `environment:` and open `https://<your-server>:3000`. Bench then serves HTTPS itself with a
self-signed certificate, which your browser asks you to accept once.

Running behind a reverse proxy, want the edge build, or need to change a setting? See
**[Installation](https://x-rous.github.io/actual-bench/getting-started/installation/)** and
**[Configuration](https://x-rous.github.io/actual-bench/administration/configuration/)**.

### Desktop app

No Docker? Install Actual Bench as an app on **Windows** or **macOS**. It runs on your own
computer and works with the **Actual desktop app**: turn on Actual's built-in server (**Set up sync →
Start**) and connect Bench to it in one click.

| Computer | Download |
|---|---|
| Windows 10 or 11 (64-bit) | [Actual-Bench-win-x64.exe](https://github.com/x-rous/actual-bench/releases/latest/download/Actual-Bench-win-x64.exe) |
| Mac with Apple silicon (M1 or later) | [Actual-Bench-mac-arm64.dmg](https://github.com/x-rous/actual-bench/releases/latest/download/Actual-Bench-mac-arm64.dmg) |
| Mac with an Intel processor | [Actual-Bench-mac-x64.dmg](https://github.com/x-rous/actual-bench/releases/latest/download/Actual-Bench-mac-x64.dmg) |

The installers aren't signed yet, so Windows and macOS warn the first time you open them. The
**[Desktop app](https://x-rous.github.io/actual-bench/administration/desktop-app/)** guide shows how
to get past the warning and connect to Actual. Moving from Docker? Export your data from App Health
and import the file into the app; the same guide shows how.

### Hosted deployment

Prefer not to run your own Docker host?

- **Fly.io** - deploy your own instance with the included `fly.toml` template: see [Deploy on Fly.io](https://x-rous.github.io/actual-bench/administration/fly-io/) for step-by-step instructions. It keeps a single always-on Machine with persistent storage, since Actual Bench's automation scheduler needs one running instance.

See **[Deployment](https://x-rous.github.io/actual-bench/administration/deployment/)** for more options.

### Connecting

Bench talks to Actual two ways, and you pick one on the connection screen:

- **Direct Actual Server** - recommended for most installations. Your browser talks to Actual directly using Actual's own browser API, so it must be able to reach your Actual Server.
- **HTTP API Server** - through [actual-http-api](https://github.com/jhonderson/actual-http-api), for installations that use the HTTP API bridge.

Both modes support unattended server-side work after you enrol the budget for automation.

**[How to connect →](https://x-rous.github.io/actual-bench/getting-started/connecting/)**

<p align="center">
  <img src="docs/readme-images/connect.png" alt="The connection screen, with the choice between a Direct Actual Server and an HTTP API Server" width="420" />
</p>

## You're in control

Review your work before it changes your Actual budget. Most edits are staged in your browser until
you choose **Save**; workflows such as reconciliation and Cross Budget Sync let you review changes
before you **Apply** them. Scheduled changes run only when you opt into an automation.
An AI app you connect can only suggest changes, unless you give it **Read and change**.

## Documentation

Full documentation is at **[x-rous.github.io/actual-bench](https://x-rous.github.io/actual-bench/)**.

| Guide | What it covers |
|---|---|
| [Getting started](https://x-rous.github.io/actual-bench/getting-started/introduction/) | Install, connect, and the ideas the app is built on |
| [User guide](https://x-rous.github.io/actual-bench/user-guide/budget-management/) | Every feature, page by page |
| [Administration](https://x-rous.github.io/actual-bench/administration/deployment/) | Deployment, configuration, upgrades and backups |
| [Troubleshooting](https://x-rous.github.io/actual-bench/help/troubleshooting/) | When something does not work |
| [Known limitations](https://x-rous.github.io/actual-bench/help/known-limitations/) | What it deliberately does not do |
| [Privacy & your data](https://x-rous.github.io/actual-bench/privacy/) | What Bench stores, what it connects to, and how to delete it |

## Contributing

Contributions are welcome. Keep pull requests focused, user-facing, and aligned with the staged
editing model. See **[CONTRIBUTING.md](CONTRIBUTING.md)** for the workflow, and
**[FEATURES.md](FEATURES.md)** for the complete feature reference.

- **Bugs and feature requests:** [Issues](https://github.com/x-rous/actual-bench/issues)
- **Releases:** [Changelog](https://github.com/x-rous/actual-bench/releases)

## License

[MIT](LICENSE)
