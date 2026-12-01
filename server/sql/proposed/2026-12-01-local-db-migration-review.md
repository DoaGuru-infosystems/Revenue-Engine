# Local `revenue_engine` database migration review

**Status:** approved migration applied and verified on 2026-12-01. The full pre-migration backup was created and verified before schema changes.

## Pre-migration read-only baseline

- Effective connection was confirmed to the local `revenue_engine` database; credentials were not printed.
- Server: MariaDB `10.4.32`; `lower_case_table_names=1`; foreign-key checks enabled.
- 42 base tables, all InnoDB; 429 columns; 104 index rows; 20 foreign-key relationships; no views or triggers.
- Exact row counts: 155 rows in `revenue_engine_client_details`; 0 rows in each of the other 41 tables (155 total).
- Every existing table is unprefixed. None of the 42 `re_` rename targets currently exists, so there are no target-name collisions.
- The root `server/revenue_engine.sql` is a July 13, 2026 dump and matches the 42 existing table names. It is not the full current application schema.
- The local `proposal_proforma` has no `ads_snapshot`, `discount_snapshot`, `assigned_team`, `meeting_status`, `meeting_rescheduled_date`, or `last_meeting_reminder_sent_at` columns.
- Verified backup: `C:\Users\HITS\.copilot\session-state\ec235154-6d0b-4b11-abe6-f46f1440d67c\files\revenue_engine_pre_migration_20261201.sql` (98,597 bytes; SHA-256 `3EBF1BA7CFCFD7F5F42D654799A799C4CC2017A6832C4B6C3184569F20A6C5CA`).

## Applied migration verification

- All 42 unprefixed tables were renamed to their `re_` names. Each original row count is preserved: 155 rows in `re_revenue_engine_client_details`, 0 in each of the other 41 renamed tables.
- All 11 proposed tables now exist, including the reviewed inferred `re_additional_services` table. `re_proforma_counters` contains the three expected initial rows (`PROF`, `BAL_PROF`, `QTN`).
- The database now has 53 base tables and 25 foreign-key relationships (20 preserved plus 5 added). No views, triggers, routines, or events were present in the baseline.
- All required columns, indexes, and the `re_proposals.status` `partially_paid` value were verified.
- The lone controller query against `re_proposal` was corrected to use `re_proposals`; JavaScript syntax check passed.

## Existing table inventory and proposed name mapping

The proposed rename keeps the existing table and its data, columns, indexes, primary key, engine, and foreign keys; it does not create an empty replacement. The mapping below adds `re_` literally, as requested.

| Existing table | Proposed table |
|---|---|
| `addtional_service` | `re_addtional_service` |
| `ads_campaign_details` | `re_ads_campaign_details` |
| `ads_campaign_details_invoice` | `re_ads_campaign_details_invoice` |
| `amount_remaining` | `re_amount_remaining` |
| `assign_quotation` | `re_assign_quotation` |
| `calculator_transactions` | `re_calculator_transactions` |
| `categories` | `re_categories` |
| `client_requirement_links` | `re_client_requirement_links` |
| `complimentary` | `re_complimentary` |
| `complimentary_invoice` | `re_complimentary_invoice` |
| `discount` | `re_discount` |
| `discount_settings` | `re_discount_settings` |
| `editing_types` | `re_editing_types` |
| `invoice` | `re_invoice` |
| `invoice_client_notes` | `re_invoice_client_notes` |
| `invoice_graphic` | `re_invoice_graphic` |
| `invoice_notes_data` | `re_invoice_notes_data` |
| `notes_bydefault` | `re_notes_bydefault` |
| `notes_data` | `re_notes_data` |
| `plans_notes` | `re_plans_notes` |
| `plan_client_notes` | `re_plan_client_notes` |
| `plan_data` | `re_plan_data` |
| `plan_details` | `re_plan_details` |
| `proposals` | `re_proposals` |
| `proposal_payment_records` | `re_proposal_payment_records` |
| `proposal_proforma` | `re_proposal_proforma` |
| `public_access_logs` | `re_public_access_logs` |
| `quotation_status` | `re_quotation_status` |
| `requirement_submissions` | `re_requirement_submissions` |
| `requirement_submission_items` | `re_requirement_submission_items` |
| `revenue_engine_ads` | `re_revenue_engine_ads` |
| `revenue_engine_client_details` | `re_revenue_engine_client_details` |
| `revenue_engine_employees` | `re_revenue_engine_employees` |
| `service_progress` | `re_service_progress` |
| `services` | `re_services` |
| `team_members` | `re_team_members` |
| `teams` | `re_teams` |
| `workflow_payment_ledger` | `re_workflow_payment_ledger` |
| `workflow_project_assignments` | `re_workflow_project_assignments` |
| `workflow_remarks` | `re_workflow_remarks` |
| `workflow_strategy` | `re_workflow_strategy` |
| `workflow_task_assignments` | `re_workflow_task_assignments` |

`clients` is not an existing table in this database; client records are in `revenue_engine_client_details`, which maps to `re_revenue_engine_client_details`.

## Backend/code findings

- There is no `models`/ORM directory. Controllers and services use direct SQL through `server/connect.js` and the `mysql` package.
- The one Express router delegates to controllers; route declarations themselves do not create or migrate database objects.
- `server/init` does not run database migrations. It initializes application state and the `.tmp` directory.
- Current backend source references the 42 prefixed equivalents above plus newer table names. The local database currently has none of the prefixed equivalents.
- Existing foreign keys (20) all reference tables within the 42-table set. A table rename should preserve them; InnoDB/MariaDB updates referenced table names on rename. The proposed script does not disable foreign-key checks.

## New tables and compatibility gaps

### Definitions available in repository migrations

These are absent from the current database and have `CREATE TABLE` definitions in `server/sql`:

- `re_balance_proforma`
- `re_proforma_counters`
- `re_project_sync`
- `re_project_sync_tasks`
- `re_webhook_outbox`
- `re_webhook_inbox_log`
- `re_quotation`
- `re_quotation_services`
- `re_quotation_ads`
- `message_notification` (intentionally unprefixed in both migration and code)

`re_notes_bydefault` and `re_workflow_payment_ledger` will already exist after renaming; they do not need replacement tables.

### Resolved gaps and review items

1. **`re_additional_services`:** actively read/written by controllers, but no `CREATE TABLE` exists in the checked SQL files or Git history. Code establishes the needed columns. The proposed DDL now supplies a conservative inferred schema using the existing integer service/category keys, decimal amount, and indexes; it deliberately adds no foreign keys because deletion behavior is not formally specified. Review the inferred types before approving execution. The existing `addtional_service` table has a different transaction-row schema and must not be reused.
2. **`re_proposal` singular query:** all schema/migration and other controller references use `re_proposals`. The lone singular reference in `re_getController.js` was corrected to `re_proposals`; no compatibility view is needed.
3. **Proforma columns:** the local table lacks `ads_snapshot`, `discount_snapshot`, `assigned_team`, `meeting_status`, `meeting_rescheduled_date`, and `last_meeting_reminder_sent_at`. The proposed DDL adds them. Snapshot types follow the corresponding balance-proforma migration (`LONGTEXT` and `TEXT`); the four reminder-column types match `server/sql/run_reminder_migration.js`.

### Known missing columns (definitions exist in migrations)

After the 42-table rename, repository migrations define these absent changes:

- `re_proposal_proforma`: `proforma_number`, `payment_status`, `adjustment_amount`, `adjustment_snapshot`, `previous_balance_amount`, `is_carried_forward`, `carried_into_proforma_id`, `service_amount`, `ad_budget_amount`, `quotation_id`; indexes `idx_proforma_number` and `idx_pf_quotation_id`.
- `re_proposals.status`: add the `partially_paid` enum value while preserving the other current values.
- `re_invoice`: `adjustment_amount`, `adjustment_snapshot`, `previous_balance_amount`.
- `re_complimentary`, `re_complimentary_invoice`, `re_invoice_graphic`: `additional_services`.
- `re_proposal_payment_records`: `realized_service_amount`.

The local database already has the older May–July migration columns, invoice foreign keys, and `quotation_status` enum from those migrations. They should not be re-added. `proposal_proforma.proposal_id` is already nullable, so that part of the quotation migration is also already satisfied.

## SQL migration history reviewed, oldest to newest

All 18 historical `.sql` files in `server/sql` were reviewed, along with relevant JavaScript migration runners:

- **May:** expands `quotation_status.status`; creates `workflow_payment_ledger` (already present locally).
- **June:** creates proposal/proforma/payment workflow tables; adds proposal notes/status, proforma snapshots/status, invoice proposal columns/FKs, payment notes and `txn_id`.
- **July 7:** moves legacy tables from `dm_calculator` to database `revenue_engine`, renaming three `dm_calculator_*` tables to `revenue_engine_*`; it does **not** add `re_` to the other table names.
- **July 8:** adds public-token columns and `public_access_logs` (present locally).
- **September:** defines balance proforma/counter tables, seeds counters, adds proforma/payment/status fields, and defines `re_notes_bydefault`.
- **October 14–17:** adds adjustment, previous-balance, carry-forward and additional-services snapshot columns.
- **October 16:** defines `message_notification`; meeting-column comments are implemented by `run_reminder_migration.js`, which adds `assigned_team VARCHAR(255)`, `meeting_status ENUM('pending','done','rescheduled','cancelled')`, `meeting_rescheduled_date DATE`, and `last_meeting_reminder_sent_at DATETIME`.
- **October 24:** adds service/ad budget fields and creates quotation, quotation-service, and quotation-ad tables; adds `quotation_id` to proforma.
- **October 31:** creates project-sync, webhook inbox/outbox, and project-sync-task tables with foreign keys.

Historical May–July migrations target unprefixed table names and are already reflected in the current local schema. They must not be blindly replayed. The July 7 database-move script is also inapplicable because the local database is already `revenue_engine`. Later migrations target `re_` names and depend on the proposed prefix rename.

## Execution record

1. The user reviewed and explicitly approved the plan, including the inferred `re_additional_services` definition.
2. A full backup was created and verified before any database changes.
3. The 42-table rename and consolidated schema additions were applied; historical migrations that were already satisfied were not replayed.
4. Row counts, required tables and columns, indexes, foreign keys, and counter seeds were verified afterward.

The adjacent `.sql` files record the statements that were applied. Do not rerun the rename script against the migrated database.
