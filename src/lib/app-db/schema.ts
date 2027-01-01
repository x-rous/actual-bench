export const APP_META_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at text NOT NULL
);
`;

export const SYNC_FLOW_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_flows (
  id text PRIMARY KEY,
  name text NOT NULL,
  enabled integer NOT NULL DEFAULT 1,
  description text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const SYNC_MAPPING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_mappings (
  id text PRIMARY KEY,
  flow_id text NOT NULL REFERENCES sync_flows(id) ON DELETE CASCADE,
  source_connection_fingerprint text NOT NULL,
  source_budget_id text NOT NULL,
  source_account_id text,
  source_entity_type text NOT NULL,
  source_transaction_id text,
  source_split_id text,
  source_item_key text NOT NULL,
  source_fingerprint text NOT NULL,
  target_connection_fingerprint text NOT NULL,
  target_budget_id text NOT NULL,
  target_account_id text,
  target_entity_type text NOT NULL,
  target_transaction_id text,
  target_item_key text,
  target_fingerprint text,
  target_marker text,
  created_run_id text REFERENCES sync_flow_runs(id) ON DELETE SET NULL,
  status text NOT NULL,
  last_seen_at text,
  last_applied_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  UNIQUE(flow_id, source_item_key)
);
`;

// Historical (v1) shape only - reused by the already-shipped version-1
// migration, so never edited in place (AGENTS.md: "Never rewrite a migration
// that may have shipped"). Every install creates this table and then
// immediately drops it again via applySyncFlowLegsCollapse (migrations.ts
// v31): a flow's route lives directly on sync_flows now.
export const SYNC_FLOW_LEG_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_flow_legs (
  id text PRIMARY KEY,
  flow_id text NOT NULL REFERENCES sync_flows(id) ON DELETE CASCADE,
  position integer NOT NULL,
  source_ref_json text NOT NULL,
  target_ref_json text NOT NULL,
  filter_json text NOT NULL,
  transform_json text NOT NULL,
  options_json text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const SYNC_FLOW_RUN_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_flow_runs (
  id text PRIMARY KEY,
  flow_id text REFERENCES sync_flows(id) ON DELETE SET NULL,
  status text NOT NULL,
  started_at text NOT NULL,
  finished_at text,
  summary_json text NOT NULL,
  error_json text
);
`;

export const SYNC_FLOW_RUN_ITEM_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_flow_run_items (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES sync_flow_runs(id) ON DELETE CASCADE,
  -- Historical (v1) column, dropped by applySyncFlowLegsCollapse (migrations.ts
  -- v31) once sync_flow_legs itself is gone. Never written by any caller.
  leg_id text REFERENCES sync_flow_legs(id) ON DELETE SET NULL,
  source_item_ref_json text NOT NULL,
  target_item_ref_json text,
  status text NOT NULL,
  message text,
  created_at text NOT NULL
);
`;

export const SYNC_FLOW_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_legs_flow_position ON sync_flow_legs(flow_id, position)",
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_runs_flow_started ON sync_flow_runs(flow_id, started_at)",
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_run_items_run ON sync_flow_run_items(run_id)",
] as const;

export const SYNC_PLATFORM_V2_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_sync_flows_type_updated ON sync_flows(flow_type, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_run_items_flow ON sync_flow_run_items(flow_id)",
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_run_items_source ON sync_flow_run_items(flow_id, source_item_key)",
  "CREATE INDEX IF NOT EXISTS idx_sync_mappings_flow_source ON sync_mappings(flow_id, source_item_key)",
  "CREATE INDEX IF NOT EXISTS idx_sync_mappings_target_marker ON sync_mappings(target_marker)",
  "CREATE INDEX IF NOT EXISTS idx_sync_mappings_source_entity ON sync_mappings(source_entity_type, source_transaction_id)",
] as const;

// v3: stable run-item ordering for preview rendering.
export const SYNC_PLATFORM_V3_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_sync_flow_run_items_run_sequence ON sync_flow_run_items(run_id, sequence)",
] as const;

// v4 (RD-058): encrypted credential vault for unattended server-side sync.
// One row per enrolled connection→budget (keyed by connection fingerprint).
// The secret blob (API key [+ encryption password]) is AES-256-GCM sealed; the
// key comes from the vault key (credentials/vaultKey.ts) and is never stored here.
export const SYNC_CREDENTIAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_credentials (
  connection_fingerprint text PRIMARY KEY,
  mode text NOT NULL,
  base_url text NOT NULL,
  budget_sync_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// ── Remembered connection credentials (RD-061 / PR-026a) ─────────────────────
// Opt-in, passphrase-sealed reconnect credentials. Kept separate from
// `sync_credentials` (unattended vault) so the two concerns never share
// ciphertext or a key. The secret blob is sealed with a key derived from the
// user's unlock passphrase; only the salt + AES-256-GCM blob are stored.
export const CONNECTION_CREDENTIAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS connection_credentials (
  connection_fingerprint text PRIMARY KEY,
  mode text NOT NULL,
  base_url text NOT NULL,
  budget_sync_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// ── Server-scoped remembered credentials (RD-063 / PR-028a) ──────────────────
// Credentials are server-scoped (mode + URL), so one saved server opens any of
// its budgets. Budget encryption passwords stay per-budget. Both are sealed with
// the same passphrase-derived vault key as the (per-budget) table above.
export const SERVER_CREDENTIAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS server_credentials (
  server_fingerprint text PRIMARY KEY,
  mode text NOT NULL,
  base_url text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const BUDGET_ENCRYPTION_CREDENTIAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS budget_encryption_credentials (
  server_fingerprint text NOT NULL,
  budget_sync_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (server_fingerprint, budget_sync_id)
);
`;

// ── Remembered budgets (RD-063 / PR-028f) ────────────────────────────────────
// Non-secret record of which budgets you've opened on a remembered server, so
// the connect page can offer one-click reconnect straight into a budget (the
// server credential + any per-budget encryption password are revealed behind the
// scenes). Holds no secret material — only the budget's sync id and display name.
export const REMEMBERED_BUDGET_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS remembered_budgets (
  server_fingerprint text NOT NULL,
  budget_sync_id text NOT NULL,
  name text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  last_opened_at text NOT NULL,
  PRIMARY KEY (server_fingerprint, budget_sync_id)
);
`;

// ── Saved ActualQL queries (RD-064 / PR-029) ─────────────────────────────────
// Global to the Actual Bench instance — intentionally NOT budget-scoped, so a
// saved query written against one budget is available from every budget. Holds
// only user-authored ActualQL text (no secrets, no copied budget data).
export const SAVED_QUERY_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS saved_queries (
  id text PRIMARY KEY,
  name text NOT NULL,
  query text NOT NULL,
  is_favorite integer NOT NULL DEFAULT 0,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// ── Payee cleanup suppressions (RD-078 / PR-041d) ────────────────────────────
//
// A user's "these are not duplicates" decisions. Budget-scoped, because payee
// ids and names belong to one budget file.
//
// Both `payee_ids` and `normalized_names` are stored on purpose. Ids are the
// precise key but do not survive the merge or deletion of the payees involved;
// normalized names outlive them but can collide with a genuinely new payee. A
// suppression matches when *either* still identifies the same relationship, and
// the pair as a whole is what is suppressed — never an individual payee, which
// must stay eligible for other clusters.
export const PAYEE_CLEANUP_SUPPRESSION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS payee_cleanup_suppressions (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  kind text NOT NULL,
  payee_ids text NOT NULL,
  normalized_names text NOT NULL,
  detector_ids text NOT NULL,
  note text,
  created_at text NOT NULL
);
`;

export const PAYEE_CLEANUP_SUPPRESSION_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_payee_cleanup_suppressions_budget
  ON payee_cleanup_suppressions (budget_sync_id);
`;

// ── Rule Diagnostics dismissals (F-103 / PR-049) ─────────────────────────────
// The user's "not a problem" decisions about their own rules. No credentials,
// no budget data — rule ids, content signatures, and the evidence the decision
// was made about.
//
// Two identity columns on purpose. `rule_ids` breaks the moment a rule is
// merged, because merging mints a new id and deletes the originals — which is
// this page's own primary fix. `signatures` survives that, and survives a save
// reassigning a staged rule's id. Matching on either keeps a decision alive
// without letting it silence something the user has never seen.
export const RULE_DIAGNOSTICS_DISMISSAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS rule_diagnostics_dismissals (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  code text NOT NULL,
  rule_ids text NOT NULL,
  signatures text NOT NULL,
  discriminator text,
  note text,
  created_at text NOT NULL
);
`;

export const RULE_DIAGNOSTICS_DISMISSAL_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_rule_diagnostics_dismissals_budget
  ON rule_diagnostics_dismissals (budget_sync_id);
`;

// ── FX / multi-currency consolidation (RD-056 / PR-025a) ─────────────────────
// The database is the authoritative FX registry; Frankfurter only populates it.
export const FX_RATE_IMPORT_BATCH_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS fx_rate_import_batches (
  id text PRIMARY KEY,
  filename text NOT NULL,
  imported_at text NOT NULL,
  inserted_count integer NOT NULL DEFAULT 0,
  replaced_count integer NOT NULL DEFAULT 0,
  rejected_count integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  created_by text,
  notes text
);
`;

// Rate stored as a decimal string (high precision); amounts never floated.
export const FX_RATES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS fx_rates (
  id text PRIMARY KEY,
  base_currency text NOT NULL,
  quote_currency text NOT NULL,
  requested_date text NOT NULL,
  effective_date text NOT NULL,
  rate text NOT NULL,
  source text NOT NULL,
  provider text,
  status text NOT NULL DEFAULT 'active',
  is_user_override integer NOT NULL DEFAULT 0,
  import_batch_id text REFERENCES fx_rate_import_batches(id) ON DELETE SET NULL,
  derived_from_fx_rate_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  created_by text,
  notes text
);
`;

// Immutable per-transaction snapshot: the rate actually applied. source_amount /
// converted_amount are integer minor units (Actual-compatible).
export const TRANSACTION_FX_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS transaction_fx (
  id text PRIMARY KEY,
  transaction_id text NOT NULL,
  fx_rate_id text REFERENCES fx_rates(id) ON DELETE SET NULL,
  source_currency text NOT NULL,
  target_currency text NOT NULL,
  source_amount integer NOT NULL,
  converted_amount integer NOT NULL,
  applied_rate text NOT NULL,
  requested_date text NOT NULL,
  effective_date text NOT NULL,
  source text NOT NULL,
  provider text,
  is_manual integer NOT NULL DEFAULT 0,
  applied_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const FX_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_fx_rates_pair_requested ON fx_rates(base_currency, quote_currency, requested_date)",
  "CREATE INDEX IF NOT EXISTS idx_fx_rates_pair_effective ON fx_rates(base_currency, quote_currency, effective_date)",
  // At most one active rate per pair + requested date (app also guards in a txn).
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_fx_rates_active_pair_date ON fx_rates(base_currency, quote_currency, requested_date) WHERE status = 'active'",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_transaction_fx_transaction ON transaction_fx(transaction_id)",
];

// ── Bank statement reconciliation (RD-071 / PR-034a) ─────────────────────────
// A reconciliation session survives navigation, browser restart, and a partial
// Apply. Unlike the sync tables, these rows hold *budget content* — the
// normalized statement the user imported — so the docs call that out and
// sessions are user-deletable.
//
// Nothing here is written to Actual: everything in these tables is a staged
// proposal until the user explicitly applies it.
export const RECONCILIATION_PROFILE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS reconciliation_profiles (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  name text NOT NULL,
  -- Column mapping + date/sign/decimal conventions (ColumnMapping).
  mapping_json text NOT NULL,
  -- Matching config incl. the user's text-target selection (MatchConfig).
  match_config_json text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// PDF detection profiles describe a bank's document layout, not an Actual
// account. They are global to this Actual Bench installation so one HSBC
// layout can be reused by several accounts and budgets. Bank names are groups,
// not inferred account metadata. The active account mapping points directly to
// a profile and contains only stable Actual identifiers, never statement text.
/**
 * A saved statement layout: how to read one bank's statements.
 *
 * A bank is a label here, not a table. It has no attributes and no lifecycle,
 * Actual records no bank against an account, and its only job is to group
 * layouts in a list - which a column does, without a second row to keep in
 * step or a foreign key to cascade.
 */
export const PDF_STATEMENT_LAYOUT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_statement_layouts (
  id text PRIMARY KEY,
  bank_name text NOT NULL COLLATE NOCASE,
  name text NOT NULL COLLATE NOCASE,
  layout_json text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  UNIQUE(bank_name, name)
);
`;

/**
 * Which layout an account reads its statements with.
 *
 * Its own table rather than a list on the layout: the cascade deletes the
 * assignments with the layout, the primary key enforces one default per
 * account, and assigning does not have to read and rewrite a row someone else
 * may be writing at the same time.
 */
export const PDF_STATEMENT_LAYOUT_ACCOUNT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_statement_layout_accounts (
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  layout_id text NOT NULL REFERENCES pdf_statement_layouts(id) ON DELETE CASCADE,
  updated_at text NOT NULL,
  PRIMARY KEY(budget_sync_id, account_id)
);
`;

export const PDF_STATEMENT_LAYOUT_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_pdf_statement_layout_account ON pdf_statement_layout_accounts(layout_id)",
  "CREATE INDEX IF NOT EXISTS idx_pdf_statement_layout_bank ON pdf_statement_layouts(bank_name COLLATE NOCASE)",
];

export const PDF_DETECTION_BANK_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_detection_banks (
  id text PRIMARY KEY,
  name text NOT NULL COLLATE NOCASE UNIQUE,
  default_profile_id text REFERENCES pdf_detection_profiles(id) ON DELETE SET NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const PDF_DETECTION_PROFILE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_detection_profiles (
  id text PRIMARY KEY,
  bank_id text NOT NULL REFERENCES pdf_detection_banks(id) ON DELETE CASCADE,
  name text NOT NULL COLLATE NOCASE,
  profile_json text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  UNIQUE(bank_id, name)
);
`;

// Legacy v26/v27 association retained so existing databases can migrate its
// resolved profile into pdf_detection_account_profiles in v28.
export const PDF_DETECTION_ACCOUNT_BANK_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_detection_account_banks (
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  bank_id text NOT NULL REFERENCES pdf_detection_banks(id) ON DELETE CASCADE,
  preferred_profile_id text REFERENCES pdf_detection_profiles(id) ON DELETE SET NULL,
  updated_at text NOT NULL,
  PRIMARY KEY(budget_sync_id, account_id)
);
`;

// Direct account-to-layout assignment. Bank records group profiles for people;
// they are not inferred from Actual account metadata and do not participate in
// profile selection.
export const PDF_DETECTION_ACCOUNT_PROFILE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS pdf_detection_account_profiles (
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  profile_id text NOT NULL REFERENCES pdf_detection_profiles(id) ON DELETE CASCADE,
  updated_at text NOT NULL,
  PRIMARY KEY(budget_sync_id, account_id)
);
`;

export const PDF_DETECTION_PROFILE_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_pdf_detection_profiles_bank ON pdf_detection_profiles(bank_id, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_pdf_detection_account_bank ON pdf_detection_account_banks(bank_id)",
] as const;

export const RECONCILIATION_SESSION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS reconciliation_sessions (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  account_name text,
  profile_id text REFERENCES reconciliation_profiles(id) ON DELETE SET NULL,
  status text NOT NULL,
  statement_name text,
  statement_start text,
  statement_end text,
  candidate_start text,
  candidate_end text,
  -- Fingerprint of the imported source, for duplicate-statement detection.
  statement_fingerprint text,
  -- Which kind of file the statement came from: 'delimited' | 'ofx' | 'qif'.
  -- Nullable, because a session created before this column has no answer and
  -- guessing one from the filename would present an inference as a fact.
  statement_format text,
  -- Session-level overrides of the profile's match config, when set.
  match_config_json text,
  totals_json text,
  -- Outcome of each apply operation, keyed by operation id. Persisted as each
  -- write happens so an interrupted apply leaves a truthful record of what
  -- already ran, and a retry can skip it rather than repeat it.
  apply_results_json text,
  -- How staged changes are turned into writes: where the statement description
  -- goes on a created transaction, and anything else that shapes the write
  -- rather than the match.
  apply_config_json text,
  -- A short label the user gives a session ("July close", "Q3 audit"), so a
  -- list of reruns and corrections for one account can be told apart by what
  -- they were *for* rather than only by when they were made.
  tag text,
  -- The credit-card statement whose bank figures were entered for this reconciliation (a link only; v50).
  card_statement_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  applied_at text
);
`;

export const RECONCILIATION_STATEMENT_ROW_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS reconciliation_statement_rows (
  id text PRIMARY KEY,
  session_id text NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE CASCADE,
  source_row_number integer NOT NULL,
  posted_date text NOT NULL,
  -- Integer minor units, sign preserved exactly.
  amount integer NOT NULL,
  -- The bank's own merchant/payee text (RD-072): what Actual stores as
  -- imported_payee, and the candidate a payee is resolved from. Named for its
  -- destination rather than "description", because the statement's two text
  -- channels go to two different Actual fields.
  imported_payee text NOT NULL,
  -- The bank's separate memo/details field, when the statement supplied one.
  bank_notes text,
  bank_reference text,
  -- A stable bank transaction id (OFX FITID). Matching evidence only: it is
  -- never written as Actual's imported_id, which carries our own deterministic
  -- retry marker.
  external_id text,
  -- Some statements distinguish the transaction date from the posting date.
  transaction_date text,
  -- Foreign-currency transactions: the amount the bank printed in the original
  -- currency, in integer minor units. Persisted because matching uses it as a
  -- second exact key, so a resumed session that lost it would silently stop
  -- matching every foreign purchase.
  original_amount integer,
  original_currency text,
  -- Stable hash of the raw cells; backs the deterministic create marker.
  fingerprint text NOT NULL,
  -- The untouched source row, never overwritten.
  raw_json text NOT NULL
);
`;

export const RECONCILIATION_ITEM_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS reconciliation_items (
  id text PRIMARY KEY,
  session_id text NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE CASCADE,
  -- Arrays, so a later grouped N:M relationship needs no migration. V1 writes
  -- at most one id in each.
  statement_row_ids_json text NOT NULL DEFAULT '[]',
  actual_transaction_ids_json text NOT NULL DEFAULT '[]',
  disposition text NOT NULL,
  reason_code text,
  -- Match evidence: type, confidence, label, tier, structured reasons, and the
  -- evidence source (bench/manual, with native reserved).
  match_json text,
  -- Guardrail classification derived from the Actual snapshot.
  guards_json text,
  -- The snapshot the session matched against, for drift detection before Apply.
  actual_snapshot_json text,
  -- Per-field { original, staged, source } provenance.
  staged_changes_json text,
  updated_at text NOT NULL
);
`;

export const RECONCILIATION_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_reconciliation_sessions_account ON reconciliation_sessions(budget_sync_id, account_id, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_reconciliation_sessions_status ON reconciliation_sessions(status, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_reconciliation_statement_rows_session ON reconciliation_statement_rows(session_id, source_row_number)",
  "CREATE INDEX IF NOT EXISTS idx_reconciliation_items_session ON reconciliation_items(session_id)",
  "CREATE INDEX IF NOT EXISTS idx_reconciliation_items_disposition ON reconciliation_items(session_id, disposition)",
  // One profile name per account keeps the "previous profile found" lookup unambiguous.
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_reconciliation_profiles_account_name ON reconciliation_profiles(budget_sync_id, account_id, name)",
] as const;

// ── Automation engine (RD-079 / PR-043a) ─────────────────────────────────────
//
// Job-type-agnostic scheduling. One definition per automation, one row per run.
// Cross Budget Sync becomes the first registered job type in PR-043c; nothing
// reads these tables until then.
//
// Two shape decisions are deliberate:
//
//   * `consecutive_failures` / `auto_paused_at` live on the definition row.
//     RD-058's scheduler kept them in module-scope Maps that were lost on every
//     restart, so a persistently broken flow re-armed itself after a deploy.
//     Persisting them is what makes auto-pause mean something.
//
//   * `result_json` is a **type-owned** payload, with only a small engine-owned
//     roll-up beside it. The engine must never require a job type to describe
//     itself in another type's vocabulary (a bank sync reports per-account rows;
//     a sync flow reports applied/review/blocked counts).
//
// `credential_ref` is a *reference* — the RD-063 server fingerprint — never a
// secret. Config envelopes are additionally rejected if they carry
// credential-looking fields (see jsonEnvelope's rejectSecrets).
export const AUTOMATION_DEFINITION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS automation_definitions (
  id text PRIMARY KEY,
  type text NOT NULL,
  name text NOT NULL,
  enabled integer NOT NULL DEFAULT 1,
  -- 'browser' (runs only while Bench is open) | 'server' (unattended).
  execution_mode text NOT NULL DEFAULT 'server',
  -- 'interval' | 'cron'. Exactly one of the two fields below is meaningful.
  schedule_kind text NOT NULL DEFAULT 'interval',
  interval_minutes integer,
  cron_expression text,
  -- IANA zone; cron schedules are meaningless without one, and an interval
  -- schedule still needs it to render "next run" honestly.
  timezone text NOT NULL DEFAULT 'UTC',
  -- What this automation acts on (connection/budget/account refs): JSON envelope.
  target_ref_json text NOT NULL,
  -- Vault key (RD-063 server fingerprint). Never a secret.
  credential_ref text,
  -- Type-owned configuration, validated by the job type's validateConfig.
  config_json text NOT NULL,
  -- Retry limit / backoff / pause threshold overrides.
  failure_policy_json text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  auto_paused_at text,
  auto_pause_reason text,
  last_run_at text,
  last_success_at text,
  next_run_at text,
  -- Claimed-for-execution marker. The in-memory lock cannot be trusted alone:
  -- Next evaluates route modules separately from the server boot context, so an
  -- external cron POSTing the trigger endpoint runs against a *different* module
  -- instance from the interval loop and would not see its in-flight set. The
  -- claim is taken in the database, where both instances can see it.
  running_since text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// Historical (v18) shape - ON DELETE CASCADE despite the denormalization
// below, a bug fixed by applyAutomationRunsDeleteSetNull (migrations.ts v30)
// with its own table SQL. Never edited in place: this constant is reused by
// the already-shipped v18 migration entry, and rewriting a shipped migration
// makes a fresh install's replay diverge from what real databases went
// through (AGENTS.md: "Never rewrite a migration that may have shipped").
export const AUTOMATION_RUN_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS automation_runs (
  id text PRIMARY KEY,
  -- Denormalized so a run stays readable (and renderable by its type) after its
  -- definition is deleted.
  automation_id text REFERENCES automation_definitions(id) ON DELETE CASCADE,
  type text NOT NULL,
  status text NOT NULL,
  started_at text NOT NULL,
  finished_at text,
  -- 'schedule' | 'manual' | 'retry'.
  trigger text NOT NULL DEFAULT 'schedule',
  attempt integer NOT NULL DEFAULT 1,
  execution_mode text NOT NULL DEFAULT 'server',
  -- Type-owned result payload, rendered by the job type.
  result_json text,
  -- Engine-derived cross-type roll-up: outcome + item count.
  rollup_json text,
  error_json text
);
`;

export const AUTOMATION_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_automation_runs_automation_started ON automation_runs(automation_id, started_at)",
  "CREATE INDEX IF NOT EXISTS idx_automation_definitions_type_updated ON automation_definitions(type, updated_at)",
  // The scheduler's selection query: enabled automations ordered by when they are due.
  "CREATE INDEX IF NOT EXISTS idx_automation_definitions_due ON automation_definitions(enabled, next_run_at)",
] as const;

// ── Verified backup & recovery (RD-077 / PR-047a) ────────────────────────────
//
// Four tables, because the relationships are genuinely not one-to-one and
// flattening them would lose the distinction the feature exists to make:
//
//   * a *destination* fails independently of any run that used it, so its
//     health lives with it;
//   * an *artifact* is one thing that was backed up — its identity, contents
//     and verification belong to it, not to the place it landed;
//   * a *location* is one copy of that artifact in one destination. An artifact
//     in two destinations is one artifact in two places, and a failure in one
//     of them must never read as a failure of both.
//
// No table holds a secret. S3 credentials and any backup passphrase are vault
// references; the envelope guard rejects credential-shaped fields in config.
export const BACKUP_DESTINATION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS backup_destinations (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- 'local' | 's3'
  kind text NOT NULL,
  enabled integer NOT NULL DEFAULT 1,
  -- Non-secret settings: an absolute path, or bucket/region/endpoint/prefix.
  config_json text NOT NULL,
  -- Vault fingerprint for the destination's credentials. Never a secret.
  credential_ref text,
  last_success_at text,
  last_failure_at text,
  last_failure_reason text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const BACKUP_POLICY_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS backup_policies (
  id text PRIMARY KEY,
  name text NOT NULL,
  enabled integer NOT NULL DEFAULT 1,
  -- 'budget' | 'app-db' | 'both'
  contents text NOT NULL DEFAULT 'both',
  -- Which connection/budget this policy backs up: JSON envelope.
  source_ref_json text NOT NULL,
  -- Ordered destination ids; a policy fans out to all of them.
  destination_ids_json text NOT NULL DEFAULT '[]',
  -- 'archive' | 'data' | 'deep'
  verification_level text NOT NULL DEFAULT 'data',
  -- 'none' | 'passphrase'
  encryption text NOT NULL DEFAULT 'none',
  -- Vault fingerprint for a remembered backup passphrase, so unattended scrub
  -- can re-verify encrypted artifacts. Absent means scrub reports that it
  -- cannot read them rather than pretending it did.
  encryption_credential_ref text,
  -- Tiers, minimum age, and the automatic-safety-point protection window.
  retention_json text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const BACKUP_ARTIFACT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS backup_artifacts (
  id text PRIMARY KEY,
  -- Null for an artifact discovered from a manifest whose policy is gone: the
  -- file is still real and still restorable, which is the whole point.
  policy_id text REFERENCES backup_policies(id) ON DELETE SET NULL,
  -- 'budget' | 'app-db'
  kind text NOT NULL,
  created_at text NOT NULL,
  source_budget_id text,
  source_budget_name text,
  size_bytes integer NOT NULL DEFAULT 0,
  -- Of the bytes as stored. When encrypted, plaintext_checksum_sha256 is of
  -- the archive before encryption, so a restore can be checked end to end.
  checksum_sha256 text NOT NULL,
  plaintext_checksum_sha256 text,
  encrypted integer NOT NULL DEFAULT 0,
  -- KDF, salt and IV. Never the key.
  encryption_json text,
  -- 'manual' | 'auto' | 'daily' | 'weekly' | 'monthly' | 'yearly'
  tier text NOT NULL DEFAULT 'manual',
  -- A user pin is permanent; protected_until is the automatic safety point's
  -- window, after which it prunes like anything else.
  pinned integer NOT NULL DEFAULT 0,
  protected_until text,
  -- "before payee cleanup apply" — what makes the inventory read as history.
  taken_before text,
  verification_level text,
  -- 'unverified' | 'passed' | 'failed'
  verification_status text NOT NULL DEFAULT 'unverified',
  verified_at text,
  -- Counts, date range, integrity result, anomaly findings.
  verification_json text,
  manifest_version integer NOT NULL DEFAULT 1,
  bench_version text,
  notes text
);
`;

export const BACKUP_ARTIFACT_LOCATION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS backup_artifact_locations (
  id text PRIMARY KEY,
  artifact_id text NOT NULL REFERENCES backup_artifacts(id) ON DELETE CASCADE,
  destination_id text REFERENCES backup_destinations(id) ON DELETE SET NULL,
  -- Absolute path, or object key within the destination's prefix.
  object_key text NOT NULL,
  -- 'stored' | 'failed' | 'missing' | 'deleted'
  status text NOT NULL DEFAULT 'stored',
  uploaded_at text,
  last_verified_at text,
  last_error text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const BACKUP_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_backup_artifacts_policy_created ON backup_artifacts(policy_id, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_backup_artifacts_kind_created ON backup_artifacts(kind, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_backup_locations_artifact ON backup_artifact_locations(artifact_id)",
  "CREATE INDEX IF NOT EXISTS idx_backup_locations_destination ON backup_artifact_locations(destination_id, status)",
  // One row per copy: the same artifact cannot be recorded twice in one place.
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_backup_locations_unique ON backup_artifact_locations(artifact_id, destination_id, object_key)",
] as const;

// ── Backup credentials (RD-077 / PR-047b) ────────────────────────────────────
//
// Sealed secrets for backup destinations and backup encryption, kept apart from
// the sync vault because they answer to a different question: "what does Bench
// need to write this copy", not "what does Bench need to reach your budget".
// Same sealing (AES-256-GCM under the vault key); the key is never stored.
export const BACKUP_CREDENTIAL_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS backup_credentials (
  ref text PRIMARY KEY,
  -- 's3' | 'passphrase'
  kind text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

// ── Assets & Debt configuration (RD-084 P1.3, v38) ───────────────────────────
//
// Five configuration tables, approved at gate G1 (data-model.md). Enum columns
// are text with no CHECK listing their values; CHECKs are structural, or state
// a cross-column invariant that has to name a discriminator value (AGENTS.md).
// Nothing here is a balance of record: amounts are contract inputs, and the
// ledger stays in Actual.

/** A canonical non-negative decimal string: digits, at most one point, no sign or exponent. */
function decimalSyntax(column: string): string {
  return (
    `(typeof(${column}) = 'text' AND ${column} <> '' AND ${column} NOT GLOB '*[^0-9.]*' ` +
    `AND ${column} NOT GLOB '*.*.*' AND ${column} GLOB '[0-9]*' AND ${column} NOT GLOB '*.')`
  );
}

const integerAtLeast = (column: string, min: number) => `(typeof(${column}) = 'integer' AND ${column} >= ${min})`;

export const DEBT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debts (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  debt_type text NOT NULL,
  behavior_class text NOT NULL,
  currency text NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency) AND currency NOT GLOB '*[^A-Z]*'),
  currency_minor_digits integer NOT NULL CHECK (typeof(currency_minor_digits) = 'integer' AND currency_minor_digits BETWEEN 0 AND 4),
  liability_account_id text,
  payment_account_id text,
  sign_convention text NOT NULL,
  lender_pattern text,
  execution_strategy text NOT NULL,
  drift_tolerance_minor integer NOT NULL CHECK ${integerAtLeast("drift_tolerance_minor", 0)},
  lender_charge_grace_days integer NOT NULL CHECK ${integerAtLeast("lender_charge_grace_days", 0)},
  onboarding_date text,
  loan_payment_category_id text,
  draw_category_id text,
  expected_observation_interval_days integer CHECK (expected_observation_interval_days IS NULL OR ${integerAtLeast("expected_observation_interval_days", 1)}),
  auto_apply_enabled integer NOT NULL DEFAULT 0 CHECK (auto_apply_enabled IN (0, 1)),
  drift_accepted_revision integer CHECK (drift_accepted_revision IS NULL OR (typeof(drift_accepted_revision) = 'integer' AND drift_accepted_revision BETWEEN 1 AND current_revision)),
  drift_accepted_fingerprint text,
  current_revision integer NOT NULL CHECK ${integerAtLeast("current_revision", 1)},
  current_config_json text NOT NULL CHECK (json_valid(current_config_json)),
  -- 'draft' | 'active' | 'archived'
  status text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text,
  CHECK ((status IS 'archived') = (archived_at IS NOT NULL)),
  CHECK (liability_account_id IS NULL OR payment_account_id IS NULL OR liability_account_id <> payment_account_id)
);
`;

export const DEBT_RATE_PERIOD_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_rate_periods (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  announced_at text,
  accrual_effective_from text NOT NULL,
  -- A fraction: 0.0612 is 6.12%.
  annual_rate_decimal text NOT NULL CHECK ${decimalSyntax("annual_rate_decimal")},
  payment_recalc_policy text,
  payment_effective_from text,
  rate_cap_decimal text CHECK (rate_cap_decimal IS NULL OR ${decimalSyntax("rate_cap_decimal")}),
  rate_floor_decimal text CHECK (rate_floor_decimal IS NULL OR ${decimalSyntax("rate_floor_decimal")}),
  -- NULL | 'absolute' | 'previous-payment-factor'
  payment_cap_kind text,
  payment_cap_amount_minor integer,
  payment_cap_factor_decimal text,
  source text,
  note text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  -- One shape per kind. IS, not =: a NULL kind must make a branch false, since a CHECK that is NULL passes.
  CHECK (
       (payment_cap_kind IS NULL AND payment_cap_amount_minor IS NULL AND payment_cap_factor_decimal IS NULL)
    OR (payment_cap_kind IS 'absolute' AND payment_cap_amount_minor IS NOT NULL AND payment_cap_factor_decimal IS NULL)
    OR (payment_cap_kind IS 'previous-payment-factor' AND payment_cap_factor_decimal IS NOT NULL AND payment_cap_amount_minor IS NULL)
  ),
  CHECK (payment_cap_amount_minor IS NULL OR ${integerAtLeast("payment_cap_amount_minor", 1)}),
  CHECK (payment_cap_factor_decimal IS NULL OR (${decimalSyntax("payment_cap_factor_decimal")} AND trim(replace(payment_cap_factor_decimal, '.', ''), '0') <> ''))
);
`;

export const DEBT_OFFSET_LINK_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_offset_links (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  actual_account_id text NOT NULL,
  effective_from text NOT NULL,
  -- Exclusive; NULL is open-ended.
  effective_to text,
  offset_percentage_bps integer NOT NULL CHECK (typeof(offset_percentage_bps) = 'integer' AND offset_percentage_bps BETWEEN 1 AND 10000),
  -- 'cleared' | 'total'
  balance_basis text NOT NULL,
  cap_minor integer CHECK (cap_minor IS NULL OR ${integerAtLeast("cap_minor", 1)}),
  fund_scheduled_repayments integer NOT NULL DEFAULT 0
    CHECK (typeof(fund_scheduled_repayments) = 'integer' AND fund_scheduled_repayments IN (0, 1)),
  -- NULL means funding starts with the link; interest eligibility always starts at effective_from.
  fund_scheduled_repayments_from text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
`;

export const DEBT_FUTURE_ASSUMPTION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_future_assumptions (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  -- 'extra-repayment' | 'draw' | 'fee' | 'payment-change' | 'offset-balance' | 'offset-deposit' | 'offset-withdrawal'
  assumption_kind text NOT NULL,
  effective_from text NOT NULL,
  recurrence_json text CHECK (recurrence_json IS NULL OR json_valid(recurrence_json)),
  amount_minor integer CHECK (amount_minor IS NULL OR ${integerAtLeast("amount_minor", 0)}),
  -- Fee assumptions only: 'cash-paid' | 'capitalized'.
  fee_treatment text,
  -- Offset assumptions only: an Actual account id, so not a foreign key.
  offset_account_id text,
  note text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK ((assumption_kind IS 'fee') = (fee_treatment IS NOT NULL)),
  CHECK ((assumption_kind IN ('offset-balance', 'offset-deposit', 'offset-withdrawal')) = (offset_account_id IS NOT NULL))
);
`;

export const MODEL_REVISION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS model_revisions (
  -- 'debt' | 'asset' | 'balance-link'. Polymorphic, so no foreign key.
  subject_kind text NOT NULL,
  subject_id text NOT NULL,
  revision integer NOT NULL CHECK ${integerAtLeast("revision", 1)},
  config_format text NOT NULL,
  config_version integer NOT NULL CHECK ${integerAtLeast("config_version", 1)},
  config_json text NOT NULL CHECK (json_valid(config_json)),
  config_hash text NOT NULL CHECK (length(config_hash) = 64 AND config_hash NOT GLOB '*[^0-9a-f]*'),
  change_summary text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  PRIMARY KEY (subject_kind, subject_id, revision)
);
`;

export const ASSETS_DEBT_V38_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_debts_budget_status ON debts(budget_sync_id, status)",
  // One live debt per liability account in a budget; archived debts may share it.
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_debts_live_liability_account ON debts(budget_sync_id, liability_account_id) WHERE status <> 'archived'",
  // One contractual rate per accrual date (G1 D-5).
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_rate_periods_debt_accrual ON debt_rate_periods(debt_id, accrual_effective_from)",
  "CREATE INDEX IF NOT EXISTS idx_debt_offset_links_debt ON debt_offset_links(debt_id, effective_from)",
  "CREATE INDEX IF NOT EXISTS idx_debt_offset_links_account ON debt_offset_links(actual_account_id)",
  "CREATE INDEX IF NOT EXISTS idx_debt_future_assumptions_debt ON debt_future_assumptions(debt_id, effective_from)",
] as const;

export const ASSETS_DEBT_V38_TRIGGER_SQL = [
  // A revision is evidence: it is never changed. A correction is a new revision.
  `CREATE TRIGGER IF NOT EXISTS model_revisions_immutable
     BEFORE UPDATE ON model_revisions
     BEGIN SELECT RAISE(ABORT, 'model_revisions rows are immutable'); END`,
  // model_revisions has no foreign key (it also serves assets and balance links), so a
  // physically deleted debt's revisions go with it here. Debts with history are archived,
  // and later audit tables reference revisions with ON DELETE RESTRICT.
  `CREATE TRIGGER IF NOT EXISTS debts_delete_revisions
     AFTER DELETE ON debts
     BEGIN DELETE FROM model_revisions WHERE subject_kind = 'debt' AND subject_id = OLD.id; END`,
] as const;

// ── Assets & Debt matching (RD-084 P1.4, v42) ───────────────────────────────

export const DEBT_MATCH_RULE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_match_rules (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  rule_format_version integer NOT NULL CHECK ${integerAtLeast("rule_format_version", 1)},
  conditions_json text NOT NULL CHECK (json_valid(conditions_json)),
  actions_json text NOT NULL CHECK (json_valid(actions_json)),
  enabled integer NOT NULL DEFAULT 0 CHECK (typeof(enabled) = 'integer' AND enabled IN (0, 1)),
  last_backtest_json text CHECK (last_backtest_json IS NULL OR json_valid(last_backtest_json)),
  last_backtest_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
`;

export const DEBT_TRANSACTION_LINK_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_transaction_links (
  id text PRIMARY KEY,
  debt_id text NOT NULL,
  budget_sync_id text NOT NULL,
  actual_transaction_id text NOT NULL,
  actual_parent_id text,
  role text NOT NULL,
  period_key text NOT NULL,
  link_source text NOT NULL,
  linked_at text NOT NULL,
  FOREIGN KEY (debt_id, budget_sync_id) REFERENCES debts(id, budget_sync_id) ON DELETE RESTRICT
);
`;

export const ASSETS_DEBT_V42_INDEX_SQL = [
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_debts_id_budget ON debts(id, budget_sync_id)",
  "CREATE INDEX IF NOT EXISTS idx_debt_match_rules_debt ON debt_match_rules(debt_id, purpose)",
  "CREATE INDEX IF NOT EXISTS idx_debt_transaction_links_debt_period ON debt_transaction_links(debt_id, period_key)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_transaction_links_claim ON debt_transaction_links(budget_sync_id, actual_transaction_id, role) WHERE role <> 'evidence-only'",
] as const;

// ── Assets & Debt lender observations and anchors (RD-084 P1.5, v43) ──

export const DEBT_OBSERVATION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_observations (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE RESTRICT,
  observed_on text NOT NULL,
  recorded_at text NOT NULL,
  principal_minor integer NOT NULL CHECK (typeof(principal_minor) = 'integer' AND principal_minor >= 0),
  accrued_interest_minor integer CHECK (accrued_interest_minor IS NULL OR (typeof(accrued_interest_minor) = 'integer' AND accrued_interest_minor >= 0)),
  source text NOT NULL,
  supersedes_observation_id text REFERENCES debt_observations(id) ON DELETE RESTRICT,
  note text,
  created_at text NOT NULL
);
`;

export const DEBT_ANCHOR_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS debt_anchors (
  id text PRIMARY KEY,
  debt_id text NOT NULL REFERENCES debts(id) ON DELETE RESTRICT,
  anchor_date text NOT NULL,
  principal_minor integer NOT NULL CHECK (typeof(principal_minor) = 'integer' AND principal_minor >= 0),
  accrued_interest_minor integer CHECK (accrued_interest_minor IS NULL OR (typeof(accrued_interest_minor) = 'integer' AND accrued_interest_minor >= 0)),
  carried_remainder_decimal text,
  source text NOT NULL,
  observation_kind text,
  observation_id text,
  config_revision integer NOT NULL CHECK ${integerAtLeast("config_revision", 1)},
  created_at text NOT NULL
);
`;

export const ASSETS_DEBT_V43_INDEX_SQL = [
  "CREATE INDEX IF NOT EXISTS idx_debt_observations_debt_date ON debt_observations(debt_id, observed_on)",
  "CREATE INDEX IF NOT EXISTS idx_debt_anchors_debt_date ON debt_anchors(debt_id, anchor_date)",
] as const;

// ── Assets & Debt postings (RD-084 P1.6, v44) ──
//
// The trimmed manual-apply design (data-model.md "financial_postings"). Enum
// membership is not checked (D-1); the cross-column check below is the
// database's own guard that no posting reaches a decided state without the
// user's recorded decision time (SC-018).
export const FINANCIAL_POSTING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS financial_postings (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL,
  subject_kind text NOT NULL,
  subject_id text NOT NULL,
  posting_kind text NOT NULL,
  period_key text NOT NULL,
  generation integer NOT NULL CHECK ${integerAtLeast("generation", 1)},
  config_revision integer NOT NULL CHECK ${integerAtLeast("config_revision", 1)},
  input_format_version integer NOT NULL CHECK ${integerAtLeast("input_format_version", 1)},
  input_snapshot_json text NOT NULL CHECK (json_valid(input_snapshot_json)),
  input_hash text NOT NULL,
  engine_versions_json text NOT NULL CHECK (json_valid(engine_versions_json)),
  output_snapshot_json text NOT NULL CHECK (json_valid(output_snapshot_json)),
  classification text NOT NULL,
  classification_reasons_json text NOT NULL CHECK (json_valid(classification_reasons_json)),
  idempotency_marker text,
  status text NOT NULL,
  decided_at text,
  applied_at text,
  actual_ids_json text CHECK (actual_ids_json IS NULL OR json_valid(actual_ids_json)),
  reversal_of text REFERENCES financial_postings(id) ON DELETE RESTRICT,
  error_json text CHECK (error_json IS NULL OR json_valid(error_json)),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK (status NOT IN ('approved', 'applying', 'applied', 'failed', 'indeterminate', 'declined', 'reversed') OR decided_at IS NOT NULL)
);
`;

export const ASSETS_DEBT_V44_INDEX_SQL = [
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_postings_live ON financial_postings(subject_kind, subject_id, posting_kind, period_key) WHERE status IN ('applying', 'applied', 'indeterminate')",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_postings_marker ON financial_postings(idempotency_marker) WHERE idempotency_marker IS NOT NULL AND status IN ('applying', 'applied', 'indeterminate')",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_postings_reuse ON financial_postings(subject_kind, subject_id, posting_kind, period_key, input_hash) WHERE status = 'proposed'",
  "CREATE INDEX IF NOT EXISTS idx_financial_postings_subject_status ON financial_postings(subject_kind, subject_id, status)",
] as const;

/**
 * Snapshots, identity and the marker never change after insert; only workflow
 * columns move. Classification may change only on `indeterminate -> proposed`
 * (recovery found nothing, so the retry is reviewed), which the repository owns.
 */
export const ASSETS_DEBT_V44_TRIGGER_SQL = [
  `CREATE TRIGGER IF NOT EXISTS financial_postings_identity_immutable
   BEFORE UPDATE OF budget_sync_id, subject_kind, subject_id, posting_kind, period_key, generation,
     config_revision, input_format_version, input_snapshot_json, input_hash, engine_versions_json,
     output_snapshot_json, idempotency_marker, reversal_of, created_at
   ON financial_postings
   BEGIN SELECT RAISE(ABORT, 'financial_postings snapshots and identity are immutable'); END`,
] as const;

// ── Account classes ──────────────────────────────────────────────────────────
// Bench-owned metadata: what kind of account an Actual account (or account
// group) is. Separate from the `type`/`subtype` columns Actual keeps on its own
// accounts. Keyed by Actual ids within one budget (`account_id` holds a group id
// when scope is "group"); never a copy of budget data. `account_class` is
// validated by the repository and read tolerantly, so a class added by a later
// version does not break an older reader.
export const ACCOUNT_CLASS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS account_classes (
  budget_sync_id text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('account', 'group')),
  account_id text NOT NULL,
  account_class text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, scope, account_id)
);
`;

// ── Account reporting ────────────────────────────────────────────────────────
// Legacy (unread since migration v68, which folded these choices into the Fixed Deposit and Other Fixed Asset classes):
// the Financial Reporting choice for one Actual account (a Bank account that is a fixed / restricted deposit, or an Other
// Asset that is a fixed asset). Kept because migrations are additive.
// `treatment` is validated by the repository and read tolerantly, so a value
// added by a later version does not break an older reader.
export const ACCOUNT_REPORTING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS account_reporting (
  budget_sync_id text NOT NULL,
  account_id text NOT NULL,
  treatment text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, account_id)
);
`;

// ── Account flags ────────────────────────────────────────────────────────────
// Bench-owned yes/no choices for one Actual account or account group (migration v65): "excluded" (left out of
// reports), "accessible" (an off-budget account locked by default is available now) and, since v68, "locked" (an
// off-budget account available by default is locked). Rows of the retired "offbudget-income" flag are left in place, unread. One row per flag that is on; turning a flag off deletes the row.
// Scoped to one budget. `flag` is validated by the repository and read tolerantly, so a flag added by a later version
// does not break an older reader.
export const ACCOUNT_FLAGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS account_flags (
  budget_sync_id text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('account', 'group')),
  target_id text NOT NULL,
  flag text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, scope, target_id, flag)
);
`;

/*
 * Cash buffer scenarios (Financial Insights, migration v63; the settings table is migration v64). The user's own "what if" views of the cash buffer for one budget: the
 * categories and loans left out of the monthly need and the amounts that replace the typical ones (JSON, validated in code), and
 * what the scenario came to when it was saved. Actual ids and the user's own figures only; nothing is read from or written to Actual.
 */
export const CASH_BUFFER_SETTINGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS cash_buffer_settings (
  budget_sync_id text PRIMARY KEY,
  goal_months integer,
  average_months integer NOT NULL,
  method text NOT NULL,
  updated_at text NOT NULL
);
`;

export const CASH_BUFFER_SCENARIOS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS cash_buffer_scenarios (
  budget_sync_id text NOT NULL,
  id text NOT NULL,
  name text NOT NULL,
  adjustments text NOT NULL,
  result text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, id)
);
`;

/*
 * Cashflow Planning (migration v66). One row per plan, scoped to one budget because a plan refers to that budget's
 * accounts, categories and schedules by id. The plan is one versioned JSON document (its own \`schemaVersion\`), so the plan
 * model can grow without a table change. \`revision\` rises with every save and guards against two tabs overwriting each other.
 * Bench-owned planning figures only: never Actual transactions or balances.
 */
export const CASHFLOW_PLANS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS cashflow_plans (
  budget_sync_id text NOT NULL CHECK (length(budget_sync_id) BETWEEN 1 AND 200),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 100),
  name text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  document text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, id)
);
`;

/*
 * Saved reconciliation transforms (migration v67). A named IF/THEN rule the user runs again on later
 * imports, scoped to one budget because a "Set payee" action holds that budget's payee id. The rule is
 * a JSON document validated in code (`sanitizeSavedRule`), so a reader skips what it does not
 * understand instead of failing. Never statement rows, transactions or amounts from a session.
 */
export const RECONCILIATION_TRANSFORMS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS reconciliation_transforms (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  budget_sync_id text NOT NULL CHECK (length(budget_sync_id) BETWEEN 1 AND 200),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  rule_json text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  created_at text NOT NULL,
  updated_at text NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reconciliation_transforms_budget
  ON reconciliation_transforms(budget_sync_id, position);
`;

/*
 * Credit cards (RD-098 / PR-127c, migration v48). Bench-owned metadata only: Actual ids, opaque
 * evidence hashes and the user's own statement figures and decisions. Never Actual transactions,
 * balances or credentials. Enumerations are validated in code (readers skip unknown values), so a
 * newer build can add a value without a table rebuild (AGENTS.md §6).
 */
export const CREDIT_CARD_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS credit_cards (
  id text PRIMARY KEY,
  budget_sync_id text NOT NULL CHECK (length(budget_sync_id) BETWEEN 1 AND 200),
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active',
  network text NOT NULL DEFAULT 'unknown',
  color text CHECK (color IS NULL OR (length(color) = 7 AND color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')),
  bank_time_zone text NOT NULL CHECK (length(bank_time_zone) BETWEEN 1 AND 64),
  credit_limit_minor integer CHECK (credit_limit_minor IS NULL OR (typeof(credit_limit_minor) = 'integer' AND credit_limit_minor >= 0)),
  purchase_apr_bps integer CHECK (purchase_apr_bps IS NULL OR (typeof(purchase_apr_bps) = 'integer' AND purchase_apr_bps BETWEEN 0 AND 10000)),
  interest_model text NOT NULL DEFAULT 'daily-simple-365',
  closing_day integer CHECK (closing_day IS NULL OR (typeof(closing_day) = 'integer' AND closing_day BETWEEN 1 AND 31)),
  due_rule_kind text,
  due_rule_value integer CHECK (due_rule_value IS NULL OR (typeof(due_rule_value) = 'integer' AND due_rule_value BETWEEN 0 AND 90)),
  billing_days_source text NOT NULL DEFAULT 'default',
  minimum_percent_bps integer CHECK (minimum_percent_bps IS NULL OR (typeof(minimum_percent_bps) = 'integer' AND minimum_percent_bps BETWEEN 0 AND 10000)),
  minimum_floor_minor integer CHECK (minimum_floor_minor IS NULL OR (typeof(minimum_floor_minor) = 'integer' AND minimum_floor_minor >= 0)),
  interest_category_id text,
  fee_category_id text,
  cashback_category_id text,
  statements_include_plan_balances integer NOT NULL DEFAULT 0 CHECK (statements_include_plan_balances IN (0, 1)),
  first_tracked_statement_date text CHECK (first_tracked_statement_date IS NULL OR date(first_tracked_statement_date) IS first_tracked_statement_date),
  opened_date text CHECK (opened_date IS NULL OR date(opened_date) IS opened_date),
  auto_pay text NOT NULL DEFAULT 'unknown',
  annual_fee_minor integer CHECK (annual_fee_minor IS NULL OR (typeof(annual_fee_minor) = 'integer' AND annual_fee_minor >= 0)),
  annual_fee_renewal_date text CHECK (annual_fee_renewal_date IS NULL OR date(annual_fee_renewal_date) IS annual_fee_renewal_date),
  revision integer NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK ((due_rule_kind IS NULL) = (due_rule_value IS NULL)),
  CHECK (fee_category_id IS NULL OR fee_category_id IS NOT interest_category_id),
  UNIQUE (budget_sync_id, account_id),
  UNIQUE (id, budget_sync_id)
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_plan_accounts (
  budget_sync_id text NOT NULL,
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 200),
  created_at text NOT NULL,
  PRIMARY KEY (budget_sync_id, account_id)
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_statements (
  id text PRIMARY KEY,
  card_id text NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  period_start text NOT NULL CHECK (date(period_start) IS period_start),
  closing_date text NOT NULL CHECK (date(closing_date) IS closing_date),
  due_date text NOT NULL CHECK (date(due_date) IS due_date),
  balance_minor integer NOT NULL CHECK (typeof(balance_minor) = 'integer'),
  minimum_due_minor integer NOT NULL CHECK (typeof(minimum_due_minor) = 'integer' AND minimum_due_minor >= 0),
  amount_due_minor integer CHECK (amount_due_minor IS NULL OR (typeof(amount_due_minor) = 'integer' AND amount_due_minor >= 0)),
  previous_balance_minor integer CHECK (previous_balance_minor IS NULL OR typeof(previous_balance_minor) = 'integer'),
  review_state text NOT NULL DEFAULT 'not_reviewed',
  review_hash text CHECK (review_hash IS NULL OR length(review_hash) BETWEEN 8 AND 64),
  reviewed_at text,
  scope_accepted_difference_minor integer CHECK (scope_accepted_difference_minor IS NULL OR typeof(scope_accepted_difference_minor) = 'integer'),
  revision integer NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK (period_start <= closing_date AND closing_date <= due_date),
  CHECK (amount_due_minor IS NULL OR minimum_due_minor <= amount_due_minor),
  CHECK (amount_due_minor IS NULL OR amount_due_minor <= max(balance_minor, 0)),
  CHECK (minimum_due_minor <= max(balance_minor, 0)),
  CHECK ((review_hash IS NULL) = (reviewed_at IS NULL)),
  UNIQUE (card_id, closing_date),
  UNIQUE (id, card_id)
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_statement_decisions (
  statement_id text NOT NULL,
  card_id text NOT NULL,
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  decision text NOT NULL CHECK (decision IN ('included', 'excluded')),
  bank_posting_date text CHECK (bank_posting_date IS NULL OR date(bank_posting_date) IS bank_posting_date),
  origin text NOT NULL DEFAULT 'user',
  source_hash text NOT NULL CHECK (length(source_hash) BETWEEN 8 AND 64),
  note text CHECK (note IS NULL OR length(note) <= 500),
  updated_at text NOT NULL,
  PRIMARY KEY (statement_id, transaction_id),
  FOREIGN KEY (statement_id, card_id) REFERENCES credit_card_statements(id, card_id) ON DELETE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_transaction_types (
  card_id text NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  kind text NOT NULL,
  identity_hash text NOT NULL CHECK (length(identity_hash) BETWEEN 8 AND 64),
  source_hash text NOT NULL CHECK (length(source_hash) BETWEEN 8 AND 64),
  note text CHECK (note IS NULL OR length(note) <= 500),
  updated_at text NOT NULL,
  PRIMARY KEY (card_id, transaction_id)
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_plans (
  id text PRIMARY KEY,
  card_id text NOT NULL,
  budget_sync_id text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  recorded_as text NOT NULL,
  plan_account_id text,
  plan_account_tag text CHECK (plan_account_tag IS NULL OR (length(plan_account_tag) BETWEEN 2 AND 100 AND plan_account_tag GLOB '#*')),
  status text NOT NULL DEFAULT 'active',
  original_amount_minor integer CHECK (original_amount_minor IS NULL OR (typeof(original_amount_minor) = 'integer' AND original_amount_minor > 0)),
  start_date text CHECK (start_date IS NULL OR date(start_date) IS start_date),
  opening_date text CHECK (opening_date IS NULL OR date(opening_date) IS opening_date),
  opening_principal_minor integer CHECK (opening_principal_minor IS NULL OR (typeof(opening_principal_minor) = 'integer' AND opening_principal_minor >= 0)),
  schedule_kind text,
  first_due_date text CHECK (first_due_date IS NULL OR date(first_due_date) IS first_due_date),
  instalment_count integer CHECK (instalment_count IS NULL OR (typeof(instalment_count) = 'integer' AND instalment_count BETWEEN 1 AND 360)),
  instalment_minor integer CHECK (instalment_minor IS NULL OR (typeof(instalment_minor) = 'integer' AND instalment_minor > 0)),
  apr_bps integer NOT NULL DEFAULT 0 CHECK (typeof(apr_bps) = 'integer' AND apr_bps BETWEEN 0 AND 10000),
  upfront_fee_minor integer NOT NULL DEFAULT 0 CHECK (typeof(upfront_fee_minor) = 'integer' AND upfront_fee_minor >= 0),
  monthly_fee_minor integer NOT NULL DEFAULT 0 CHECK (typeof(monthly_fee_minor) = 'integer' AND monthly_fee_minor >= 0),
  instalment_includes_costs integer NOT NULL DEFAULT 1 CHECK (instalment_includes_costs IN (0, 1)),
  minimum_percent_bps integer CHECK (minimum_percent_bps IS NULL OR (typeof(minimum_percent_bps) = 'integer' AND minimum_percent_bps BETWEEN 0 AND 10000)),
  minimum_floor_minor integer CHECK (minimum_floor_minor IS NULL OR (typeof(minimum_floor_minor) = 'integer' AND minimum_floor_minor >= 0)),
  expiry_date text CHECK (expiry_date IS NULL OR date(expiry_date) IS expiry_date),
  ended_on text CHECK (ended_on IS NULL OR date(ended_on) IS ended_on),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  revision integer NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  created_at text NOT NULL,
  updated_at text NOT NULL,
  CHECK ((recorded_as IS 'plan-account') = (plan_account_id IS NOT NULL)),
  CHECK (plan_account_tag IS NULL OR plan_account_id IS NOT NULL),
  CHECK ((opening_date IS NULL) = (opening_principal_minor IS NULL)),
  CHECK (original_amount_minor IS NOT NULL OR opening_date IS NOT NULL OR recorded_as IS 'plan-account'),
  CHECK (schedule_kind IS NOT NULL OR (first_due_date IS NULL AND instalment_count IS NULL AND instalment_minor IS NULL)),
  CHECK (schedule_kind IS NOT 'fixed' OR (first_due_date IS NOT NULL AND instalment_count IS NOT NULL AND instalment_minor IS NOT NULL)),
  CHECK (schedule_kind IS NOT 'minimum-deadline' OR (first_due_date IS NOT NULL AND instalment_count IS NOT NULL AND minimum_percent_bps IS NOT NULL)),
  CHECK (start_date IS NULL OR first_due_date IS NULL OR first_due_date > start_date),
  CHECK (ended_on IS NULL OR status IS NOT 'active'),
  FOREIGN KEY (card_id, budget_sync_id) REFERENCES credit_cards(id, budget_sync_id) ON DELETE CASCADE,
  UNIQUE (id, budget_sync_id)
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_plan_entries (
  plan_id text NOT NULL,
  budget_sync_id text NOT NULL,
  transaction_id text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),
  role text NOT NULL,
  instalment_number integer CHECK (instalment_number IS NULL OR (typeof(instalment_number) = 'integer' AND instalment_number BETWEEN 1 AND 360)),
  transfer_pair_key text CHECK (transfer_pair_key IS NULL OR length(transfer_pair_key) BETWEEN 1 AND 401),
  identity_hash text NOT NULL CHECK (length(identity_hash) BETWEEN 8 AND 64),
  source_hash text NOT NULL CHECK (length(source_hash) BETWEEN 8 AND 64),
  created_at text NOT NULL,
  PRIMARY KEY (plan_id, transaction_id),
  FOREIGN KEY (plan_id, budget_sync_id) REFERENCES credit_card_plans(id, budget_sync_id) ON DELETE CASCADE
)`,
];

/** v49: credit-limit changes, one per card per effective date; deleting a card deletes them. */
export const CREDIT_CARD_LIMIT_CHANGES_SQL = [
  `CREATE TABLE IF NOT EXISTS credit_card_limit_changes (
  card_id text NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  effective_date text NOT NULL CHECK (date(effective_date) IS effective_date),
  limit_minor integer NOT NULL CHECK (typeof(limit_minor) = 'integer' AND limit_minor >= 0),
  created_at text NOT NULL,
  PRIMARY KEY (card_id, effective_date)
)`,
];

export const CREDIT_CARD_INDEX_SQL = [
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_statements_card_closing ON credit_card_statements(card_id, closing_date)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_decisions_one_bill ON credit_card_statement_decisions(card_id, transaction_id) WHERE decision = 'included'",
  "CREATE INDEX IF NOT EXISTS idx_cc_plans_card ON credit_card_plans(card_id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_plans_own_account ON credit_card_plans(budget_sync_id, plan_account_id) WHERE plan_account_id IS NOT NULL AND plan_account_tag IS NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_plans_account_tag ON credit_card_plans(budget_sync_id, plan_account_id, plan_account_tag) WHERE plan_account_tag IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_plan_entries_one_plan ON credit_card_plan_entries(budget_sync_id, transaction_id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_plan_entries_one_pair ON credit_card_plan_entries(budget_sync_id, transfer_pair_key) WHERE transfer_pair_key IS NOT NULL",
];

export const CREDIT_CARD_TRIGGER_SQL = [
  `CREATE TRIGGER IF NOT EXISTS credit_cards_identity_immutable
  BEFORE UPDATE OF id, budget_sync_id, account_id ON credit_cards
  WHEN OLD.id IS NOT NEW.id OR OLD.budget_sync_id IS NOT NEW.budget_sync_id OR OLD.account_id IS NOT NEW.account_id
  BEGIN SELECT RAISE(ABORT, 'credit card identity is immutable'); END`,
  `CREATE TRIGGER IF NOT EXISTS credit_card_statements_no_overlap_insert
  BEFORE INSERT ON credit_card_statements
  WHEN EXISTS (SELECT 1 FROM credit_card_statements s WHERE s.card_id = NEW.card_id AND s.id <> NEW.id
               AND s.period_start <= NEW.closing_date AND s.closing_date >= NEW.period_start)
  BEGIN SELECT RAISE(ABORT, 'statement periods overlap'); END`,
  `CREATE TRIGGER IF NOT EXISTS credit_card_statements_no_overlap_update
  BEFORE UPDATE OF period_start, closing_date ON credit_card_statements
  WHEN EXISTS (SELECT 1 FROM credit_card_statements s WHERE s.card_id = NEW.card_id AND s.id <> NEW.id
               AND s.period_start <= NEW.closing_date AND s.closing_date >= NEW.period_start)
  BEGIN SELECT RAISE(ABORT, 'statement periods overlap'); END`,
];

/** PR-130a: metadata only. Actual remains the sole ledger. */
export const ASSET_REGISTRY_SQL = [
  `CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY NOT NULL, budget_sync_id TEXT NOT NULL CHECK(length(budget_sync_id) BETWEEN 1 AND 200),
    actual_account_id TEXT NOT NULL CHECK(length(actual_account_id) BETWEEN 1 AND 200),
    name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
    asset_type TEXT NOT NULL CHECK(asset_type IN ('real-estate','vehicle','investment','retirement','crypto','precious-metal','collectible','other')),
    asset_tag TEXT NOT NULL CHECK(length(asset_tag) BETWEEN 8 AND 100), description TEXT CHECK(length(description)<=2000),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT,
    UNIQUE(id,budget_sync_id), UNIQUE(budget_sync_id,asset_tag),
    CHECK((status IS 'archived') = (archived_at IS NOT NULL)))`,
  `CREATE TRIGGER IF NOT EXISTS asset_identity_guard BEFORE UPDATE ON assets
    WHEN NEW.id IS NOT OLD.id OR NEW.budget_sync_id IS NOT OLD.budget_sync_id
      OR NEW.actual_account_id IS NOT OLD.actual_account_id OR NEW.asset_tag IS NOT OLD.asset_tag
    BEGIN SELECT RAISE(ABORT,'Asset identity cannot change'); END`,
  `CREATE TABLE IF NOT EXISTS asset_ownership_periods (
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    effective_from TEXT NOT NULL CHECK(length(effective_from)=10),
    ownership_bps INTEGER NOT NULL CHECK(typeof(ownership_bps)='integer' AND ownership_bps BETWEEN 0 AND 10000),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(asset_id,effective_from))`,
  `CREATE TABLE IF NOT EXISTS asset_transaction_metadata (
    budget_sync_id TEXT NOT NULL CHECK(length(budget_sync_id) BETWEEN 1 AND 200),
    actual_transaction_id TEXT NOT NULL CHECK(length(actual_transaction_id) BETWEEN 1 AND 200),
    actual_account_id TEXT NOT NULL CHECK(length(actual_account_id) BETWEEN 1 AND 200),
    role TEXT NOT NULL CHECK(role IN ('book','cashflow')), asset_id TEXT,
    classification TEXT, note TEXT CHECK(length(note)<=2000),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(budget_sync_id,actual_transaction_id),
    FOREIGN KEY(asset_id,budget_sync_id) REFERENCES assets(id,budget_sync_id) ON DELETE RESTRICT,
    CHECK(role<>'cashflow' OR asset_id IS NOT NULL))`,
  `CREATE INDEX IF NOT EXISTS idx_assets_budget_status ON assets(budget_sync_id,status)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_budget_account ON assets(budget_sync_id,actual_account_id)`,
  `CREATE INDEX IF NOT EXISTS idx_asset_tx_account ON asset_transaction_metadata(budget_sync_id,actual_account_id,role)`,
  `CREATE INDEX IF NOT EXISTS idx_asset_tx_asset_role ON asset_transaction_metadata(asset_id,role)`,
] as const;

/*
 * AI providers and AI Assistant conversations (migration v73). A provider's key is not here: it is a row in `credentials`.
 * A conversation holds what was asked, answered and looked up, so it does contain budget data; it belongs to one budget.
 */
export const AI_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_providers (
    id text PRIMARY KEY,
    kind text NOT NULL,
    label text NOT NULL,
    base_url text NOT NULL,
    model text NOT NULL DEFAULT '',
    privacy text NOT NULL DEFAULT 'no-collection',
    is_default integer NOT NULL DEFAULT 0,
    created_at text NOT NULL,
    updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_conversations (
    budget_sync_id text NOT NULL,
    id text NOT NULL,
    title text NOT NULL,
    provider_id text,
    model text NOT NULL DEFAULT '',
    messages text NOT NULL,
    created_at text NOT NULL,
    updated_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_conversations_recent ON ai_conversations(budget_sync_id, updated_at)`,
] as const;

/*
 * AI apps allowed to use one budget through Bench's MCP server (migration v76). Only the hash of an app's token is kept.
 * `connection_fingerprint` names the unattended enrolment the budget is opened with.
 */
/** Changes an AI prepared, with what became of them; and the ids of deleted conversations, so a late save does not bring one back. */
export const AI_CHANGE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_changes (
    id text PRIMARY KEY,
    budget_sync_id text NOT NULL,
    client_id text,
    app text,
    state text NOT NULL,
    plan text NOT NULL,
    outcome text,
    created_at text NOT NULL,
    decided_at text
  )`,
  "CREATE INDEX IF NOT EXISTS ai_changes_budget ON ai_changes (budget_sync_id, created_at)",
  `CREATE TABLE IF NOT EXISTS ai_conversation_deletions (
    budget_sync_id text NOT NULL,
    id text NOT NULL,
    deleted_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, id)
  )`,
] as const;

export const AI_MEMORY_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_memory (
    budget_sync_id text PRIMARY KEY,
    facts text NOT NULL DEFAULT '[]',
    questions text NOT NULL DEFAULT '[]',
    updated_at text NOT NULL
  )`,
] as const;

/** The user's own skills, and which skills are switched off, Bench's own among them. */
export const AI_SKILL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_skills (
    budget_sync_id text NOT NULL,
    name text NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    text text NOT NULL,
    input_label text,
    input_needed integer NOT NULL DEFAULT 0,
    changes integer NOT NULL DEFAULT 0,
    auto integer NOT NULL DEFAULT 1,
    updated_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS ai_skills_off (
    budget_sync_id text NOT NULL,
    name text NOT NULL,
    PRIMARY KEY (budget_sync_id, name)
  )`,
] as const;

/** What the assistant used, by month and model, and the lookups pinned to Overview. */
/** The Transactions page: saved views, what was decided about findings, and what was changed from it. */
export const TRANSACTION_WORKSPACE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS transaction_views (
    id text PRIMARY KEY,
    budget_sync_id text NOT NULL,
    name text NOT NULL,
    pinned integer NOT NULL DEFAULT 0,
    definition text NOT NULL,
    created_at text NOT NULL,
    updated_at text NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS transaction_views_budget ON transaction_views (budget_sync_id)",
  `CREATE TABLE IF NOT EXISTS transaction_decisions (
    budget_sync_id text NOT NULL,
    finding_key text NOT NULL,
    state text NOT NULL,
    fingerprint text NOT NULL,
    until text,
    decided_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, finding_key)
  )`,
  `CREATE TABLE IF NOT EXISTS transaction_history (
    id text PRIMARY KEY,
    budget_sync_id text NOT NULL,
    created_at text NOT NULL,
    title text NOT NULL,
    entry_ids text NOT NULL,
    body text NOT NULL,
    undone_at text
  )`,
  "CREATE INDEX IF NOT EXISTS transaction_history_budget ON transaction_history (budget_sync_id, created_at)",
] as const;

export const AI_USAGE_AND_PIN_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_usage (
    month text NOT NULL,
    provider_id text NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    questions integer NOT NULL DEFAULT 0,
    requests integer NOT NULL DEFAULT 0,
    input_tokens integer NOT NULL DEFAULT 0,
    output_tokens integer NOT NULL DEFAULT 0,
    cached_tokens integer NOT NULL DEFAULT 0,
    cost real NOT NULL DEFAULT 0,
    costed_requests integer NOT NULL DEFAULT 0,
    took_ms integer NOT NULL DEFAULT 0,
    PRIMARY KEY (month, provider_id, model)
  )`,
  `CREATE TABLE IF NOT EXISTS ai_pins (
    id text PRIMARY KEY,
    budget_sync_id text NOT NULL,
    title text NOT NULL,
    tool text NOT NULL,
    input text NOT NULL,
    created_at text NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS ai_pins_budget ON ai_pins (budget_sync_id, created_at)",
] as const;

export const MCP_CLIENT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mcp_clients (
    id text PRIMARY KEY,
    label text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    connection_fingerprint text NOT NULL,
    access text NOT NULL DEFAULT 'read',
    time_zone text NOT NULL DEFAULT '',
    created_at text NOT NULL,
    last_used_at text
  )`,
] as const;

/** What a connected app called: which tool, whether it worked, how large the answer was and how long it took. Never what was asked or answered. */
export const MCP_CALL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mcp_calls (
    id integer PRIMARY KEY AUTOINCREMENT,
    client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
    at text NOT NULL,
    tool text NOT NULL,
    ok integer NOT NULL,
    size_bytes integer NOT NULL,
    took_ms integer NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS mcp_calls_client ON mcp_calls (client_id, id)",
] as const;

/** What a connected app that signs in (OAuth) was given: codes, access tokens and refresh tokens, as hashes. One `grant_id` for each time the user allowed it. */
export const MCP_SIGN_IN_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mcp_sign_ins (
    hash text PRIMARY KEY,
    client_id text NOT NULL REFERENCES mcp_clients(id) ON DELETE CASCADE,
    grant_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
    redirect_uri text,
    challenge text,
    expires_at text NOT NULL,
    used_at text
  )`,
  "CREATE INDEX IF NOT EXISTS mcp_sign_ins_grant ON mcp_sign_ins (client_id, grant_id)",
] as const;

/**
 * Monthly Close: the user's own settings and tasks, what they did in each month, and a record of each close. A month has at most one close
 * that is not reopened; the ones before it are kept. No transaction is stored, and nothing in Actual changes.
 */
export const PERIOD_CLOSE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS period_close_settings (
    budget_sync_id text PRIMARY KEY,
    body text NOT NULL,
    revision integer NOT NULL,
    updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS period_close_tasks_done (
    budget_sync_id text NOT NULL,
    month text NOT NULL,
    task_id text NOT NULL,
    done_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, month, task_id)
  )`,
  `CREATE TABLE IF NOT EXISTS period_close_proofs (
    budget_sync_id text NOT NULL,
    month text NOT NULL,
    account_id text NOT NULL,
    amount_minor integer NOT NULL,
    actual_minor integer NOT NULL,
    checked_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, month, account_id)
  )`,
  `CREATE TABLE IF NOT EXISTS period_closes (
    id text PRIMARY KEY,
    budget_sync_id text NOT NULL,
    month text NOT NULL,
    closed_at text NOT NULL,
    snapshot text NOT NULL,
    backup text,
    reopened_at text,
    reopen_reason text
  )`,
  "CREATE INDEX IF NOT EXISTS period_closes_month ON period_closes (budget_sync_id, month)",
  "CREATE UNIQUE INDEX IF NOT EXISTS period_closes_one ON period_closes (budget_sync_id, month) WHERE reopened_at IS NULL",
] as const;

/** What the user said about one task of Monthly Close in one month: which entry stands for it, that it is done anyway, or that it is skipped. */
export const PERIOD_CLOSE_CHOICE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS period_close_task_choices (
    budget_sync_id text NOT NULL,
    month text NOT NULL,
    task_id text NOT NULL,
    body text NOT NULL,
    decided_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, month, task_id)
  )`,
] as const;

/** Changes to a closed month that the user accepted, each with what the month is compared with from then on. */
export const PERIOD_CLOSE_ACCEPT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS period_close_accepts (
    id integer PRIMARY KEY AUTOINCREMENT,
    close_id text NOT NULL,
    accepted_at text NOT NULL,
    body text NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS period_close_accepts_close ON period_close_accepts (close_id)",
] as const;

/** Checks the user looked at and is content with, by what the check said then. */
export const PERIOD_CLOSE_REVIEW_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS period_close_reviews (
    budget_sync_id text NOT NULL,
    month text NOT NULL,
    check_id text NOT NULL,
    sign text NOT NULL,
    reviewed_at text NOT NULL,
    PRIMARY KEY (budget_sync_id, month, check_id)
  )`,
] as const;
