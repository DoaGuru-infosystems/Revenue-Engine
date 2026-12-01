# Live Revenue Engine transaction cleanup review

## Scope and safety

This is a review of the supplied `server/siarasys_dmcalculator.sql` dump and the previously recorded local `revenue_engine` schema review. No live database connection was made, and no SQL was executed. No application code or numbering counter was changed. The accompanying SQL file is a **manual, unexecuted proposal**.

The dump identifies `siarasys_dmcalculator` and MariaDB 10.6.28 metadata. It contains 90 tables, including 51 `re_` tables. All 51 RE tables are InnoDB in the dump. The local schema review records 53 local tables; comparing its RE application schema with the supplied dump identifies one missing exact-name RE table: `re_calculator_transactions`. The SQL proposal creates that table with `CREATE TABLE IF NOT EXISTS`; after creation the database will have 91 tables, including 52 `re_` tables. It then targets rows in 35 RE transaction/intake/detail/log tables. It does not alter, drop, truncate, or update any table, and it does not touch any non-`re_` table.

Row counts below are parsed from the supplied dump and are not a guarantee of current live counts. The 34 existing cleanup targets total **228** rows in the dump. `re_calculator_transactions` is absent from that dump; it had 0 rows in the reviewed local schema and will be created empty if it is still missing. Re-run the migration's read-only preflight against the intended database immediately before any execution.

## Table inventory and classification

### Transaction-specific tables to clear

All rows in these tables are proposed for deletion. The “dump rows” column is only the supplied dump's count.

| Table | Dump rows | Reason |
|---|---:|---|
| `re_calculator_transactions` | Absent; create empty | Per-transaction service lines keyed by `txn_id`/`client_id`. The local schema contains it; the live dump has only the legacy unprefixed `calculator_transactions`. |
| `re_addtional_service` | 0 | Per-transaction additional service lines; includes `txn_id` and client ID. Spelling is distinct from the reusable catalog table below. |
| `re_ads_campaign_details` | 2 | Per-transaction ad/campaign details; includes `txn_id`. |
| `re_ads_campaign_details_invoice` | 0 | Invoice ad line items; includes `txn_id`. |
| `re_amount_remaining` | 0 | Per-transaction outstanding amount; includes `txn_id`. |
| `re_assign_quotation` | 0 | Legacy quotation assignment records; includes `txn_id`. App router marks this flow deprecated, but these are still transaction-linked rows. |
| `re_balance_proforma` | 0 | Derived balance proformas; carries source/carried-forward proforma IDs. |
| `re_client_requirement_links` | 0 | Per-client public intake links, not reusable catalog data; deleting invalidates those links. |
| `re_complimentary` | 0 | Per-transaction complimentary service lines; includes `txn_id`. |
| `re_complimentary_invoice` | 0 | Complimentary invoice line items; includes `txn_id`. |
| `re_discount` | 11 | Per-client/per-transaction discounts; includes `txn_id`. |
| `re_invoice` | 0 | Invoice headers and payment/invoice state. |
| `re_invoice_client_notes` | 19 | Client notes tied to an invoice transaction via `txn_id`. |
| `re_invoice_graphic` | 5 | Invoice service/graphic line items; includes `txn_id`. |
| `re_plan_client_notes` | 1 | Selected plan notes tied to a client transaction via `txn_id`; distinct from reusable plan note templates. |
| `re_project_sync` | 0 | Salesforce project handoff tied to a proforma and transaction. |
| `re_project_sync_tasks` | 0 | Child task-sync records for project sync. |
| `re_proposal_payment_records` | 0 | Proposal/proforma payment history. |
| `re_proposal_proforma` | 2 | Proformas; linked to proposals by FK and to quotations by application-level `quotation_id`. |
| `re_proposals` | 11 | Proposal documents and snapshots. |
| `re_public_access_logs` | 107 | Public proposal/quotation/invoice access events; `doc_type`/`doc_id` are application-level references. |
| `re_quotation` | 2 | Quotation documents. |
| `re_quotation_ads` | 1 | Child quotation ad line items. |
| `re_quotation_services` | 7 | Child quotation service line items. |
| `re_quotation_status` | 0 | Quotation approval/status by client and transaction. |
| `re_requirement_submission_items` | 0 | Child items of public requirement submissions. |
| `re_requirement_submissions` | 0 | Client requirement intake submissions. |
| `re_service_progress` | 0 | Service progress keyed by client and transaction. |
| `re_webhook_inbox_log` | 0 | Salesforce status-event/idempotency log. |
| `re_webhook_outbox` | 0 | Salesforce project-event delivery queue/history. Clear only after confirming there are no pending events. |
| `re_workflow_payment_ledger` | 0 | Transaction payment ledger. |
| `re_workflow_project_assignments` | 0 | Transaction project/team assignments. |
| `re_workflow_remarks` | 60 | Transaction timeline/payment remarks. |
| `re_workflow_strategy` | 0 | Per-transaction service strategy. |
| `re_workflow_task_assignments` | 0 | Per-transaction task assignments. |

### Reusable master, catalog, template, or configuration tables to preserve

| Table | Dump rows | Why preserved |
|---|---:|---|
| `re_additional_services` | 4 | Reusable additional-services catalog; no transaction ID. |
| `re_categories` | 15 | Service category master. |
| `re_discount_settings` | 1 | Reusable discount configuration; distinct from per-transaction `re_discount`. |
| `re_editing_types` | 15 | Editing-type catalog. |
| `re_invoice_notes_data` | 0 | Generic invoice note text; no client or transaction key. |
| `re_notes_bydefault` | 0 | Default note templates. |
| `re_notes_data` | 1 | Generic reusable note data; no client or transaction key. |
| `re_plan_data` | 0 | Plan catalog/detail rows. |
| `re_plan_details` | 0 | Plan master rows. |
| `re_plans_notes` | 0 | Notes attached to reusable plan definitions. |
| `re_proforma_counters` | 3 | Numbering state. Intentionally not reset or updated. |
| `re_revenue_engine_ads` | 10 | Reusable advertising/pricing configuration. |
| `re_revenue_engine_client_details` | 163 | Client master records. |
| `re_revenue_engine_employees` | 2 | Employee/login master records. |
| `re_services` | 7 | Service catalog. |
| `re_team_members` | 0 | Reusable team-to-employee membership. |
| `re_teams` | 0 | Team master records. |

The distinction between `re_additional_services` (catalog) and the misspelled `re_addtional_service` (transaction lines) is intentional. Generic note tables are retained; only client/transaction note rows (`re_invoice_client_notes`, `re_plan_client_notes`) are cleared.

## Foreign-key dependency map

The dump has 25 FK edges touching RE tables and no FK from a non-`re_` table into an RE table. The new `re_calculator_transactions` table has no declared FK in the local schema. Actions are shown when explicitly declared; “default” means no `ON DELETE` action was declared in the dump.

| Child column | Parent column | Declared delete behavior |
|---|---|---|
| `re_amount_remaining.client_id` | `re_revenue_engine_client_details.id` | Default |
| `re_assign_quotation.client_id` | `re_revenue_engine_client_details.id` | CASCADE |
| `re_assign_quotation.team_id` | `re_teams.id` | SET NULL |
| `re_assign_quotation.user_id` | `re_revenue_engine_employees.id` | CASCADE |
| `re_categories.service_id` | `re_services.service_id` | CASCADE |
| `re_client_requirement_links.client_id` | `re_revenue_engine_client_details.id` | Default |
| `re_editing_types.category_id` | `re_categories.category_id` | CASCADE |
| `re_editing_types.service_id` | `re_services.service_id` | CASCADE |
| `re_invoice.proforma_id` | `re_proposal_proforma.id` | SET NULL |
| `re_invoice.proposal_id` | `re_proposals.id` | SET NULL |
| `re_plan_client_notes.client_id` | `re_revenue_engine_client_details.id` | Default |
| `re_project_sync.assigned_by_employee_id` | `re_revenue_engine_employees.id` | Default |
| `re_project_sync.proforma_id` | `re_proposal_proforma.id` | CASCADE |
| `re_project_sync_tasks.project_sync_id` | `re_project_sync.id` | CASCADE |
| `re_proposal_payment_records.proforma_id` | `re_proposal_proforma.id` | CASCADE |
| `re_proposal_payment_records.proposal_id` | `re_proposals.id` | CASCADE |
| `re_proposal_proforma.proposal_id` | `re_proposals.id` | CASCADE |
| `re_proposals.client_id` | `re_revenue_engine_client_details.id` | CASCADE |
| `re_quotation_ads.quotation_id` | `re_quotation.id` | CASCADE |
| `re_quotation_services.quotation_id` | `re_quotation.id` | CASCADE |
| `re_requirement_submission_items.submission_id` | `re_requirement_submissions.id` | CASCADE |
| `re_requirement_submissions.client_id` | `re_revenue_engine_client_details.id` | Default |
| `re_requirement_submissions.link_id` | `re_client_requirement_links.id` | CASCADE |
| `re_team_members.employee_id` | `re_revenue_engine_employees.id` | Default |
| `re_team_members.team_id` | `re_teams.id` | CASCADE |

Deletion order in the SQL proposal follows these chains: project-sync tasks before project sync; requirement items before submissions before links; quotation children before quotation; invoice/payment/balance records before proforma and proposal; proforma before proposal; and all transaction details before their document headers. Parent/master tables are not deleted.

## Application-level relationships without foreign keys

The schema has no FK for the `txn_id` links below, so they were verified against table columns and application queries. All listed tables are included in the proposed cleanup:

`re_calculator_transactions`, `re_addtional_service`, `re_ads_campaign_details`, `re_ads_campaign_details_invoice`, `re_amount_remaining`, `re_assign_quotation`, `re_complimentary`, `re_complimentary_invoice`, `re_discount`, `re_invoice`, `re_invoice_client_notes`, `re_invoice_graphic`, `re_plan_client_notes`, `re_project_sync`, `re_proposal_payment_records`, `re_proposal_proforma`, `re_proposals`, `re_quotation`, `re_quotation_status`, `re_service_progress`, `re_workflow_payment_ledger`, `re_workflow_project_assignments`, `re_workflow_remarks`, `re_workflow_strategy`, and `re_workflow_task_assignments`.

Other non-FK document links considered:

- `re_proposal_proforma.quotation_id` points to a quotation in application code, but has no FK in the dump.
- `re_balance_proforma.source_proforma_id` and `carried_into_proforma_id` refer to proformas without declared FKs.
- `re_public_access_logs.doc_type`/`doc_id` identify accessed documents without an FK.
- Webhook payloads do not have relational FKs; the inbox/outbox tables are event/idempotency records, not master data.
- Requirement links/submissions are an RE intake workflow with explicit FKs; they are included because they are client transaction/intake records, not master configuration.

The live dump's legacy non-RE table `calculator_transactions` is outside scope and remains untouched. It has 2,708 rows in the supplied dump; this proposal does not copy or rename those rows. The new `re_calculator_transactions` table therefore starts empty, matching the reviewed local row count. The runtime [`re_workflowcontroller.JS`](../../revenue_engen_server/re_controller/re_workflowcontroller.JS#L171) still queries `re_calculator_transactions`; a separate delete-controller comment calling the table retired does not remove that active read dependency. Consequently, this creates the required table but does not migrate historical rows from the legacy non-RE table. `message_notification` is present in the dump and is not changed.

## Before/after verification and recovery

The SQL file performs read-only preflight counts for both target and preserved tables, lists the schema/FK edges, and checks webhook outbox statuses without exposing payloads. It contains one separate `CREATE TABLE IF NOT EXISTS` step; in MariaDB, DDL implicitly commits and is not undone by a later `ROLLBACK`. Its transactional delete section deliberately has **no executable `COMMIT`**. Run the preflight separately, review it, run and verify the create step, then run only the transaction section in the same persistent database session:

1. Make a full pre-cleanup export. In cPanel/phpMyAdmin, select `siarasys_dmcalculator` → **Export** → **Custom** → select all tables → SQL → include both structure and data; leave database-creation/`USE` directives off if available. Save the file off-server and confirm it is non-empty. If using a shell backup tool, a typical command is:

   ```text
   mysqldump --single-transaction --routines --triggers --events --hex-blob -h <DB_HOST> -u <DB_USER> -p siarasys_dmcalculator > siarasys_dmcalculator-pre-cleanup.sql
   ```

   Enter the password only at the prompt; do not put credentials in the command or source tree. Verify the command succeeded and the SQL file has non-zero size. Capture both pre-cleanup count outputs from the migration.
2. Pause application writes, RE reminder/sync jobs, and webhook workers. Confirm the selected host/database and that all existing RE tables are InnoDB.
3. Run only the initial read-only preflight. Compare its table/FK results with this report. If the schema differs or there is an unexpected FK, stop.
4. Run the `CREATE TABLE IF NOT EXISTS re_calculator_transactions` statement separately. Verify it exists, the post-create RE table count is 52, and its columns match the local schema. Remember this DDL implicitly commits; a later `ROLLBACK` will not remove the table.
5. Capture the target and preserved count outputs. If any target count differs from the supplied-dump snapshot without an understood reason, or outbox has pending work, stop and review; do not run the deletes.
6. Run the cleanup transaction and post-checks in the same persistent session. If any target count is nonzero or any preserved-table count changed, run `ROLLBACK` in that same session.
7. Only if every target count is zero and all preserved counts match the pre-cleanup output, manually issue `COMMIT`. Resume jobs/writes only after confirming the database state.
8. If cleanup was committed incorrectly, do not try to reverse it with guessed INSERTs. Create a separate staging database in cPanel/MySQL, import the backup there (first confirm the dump has no directive that redirects the import to the live database), and validate the recovered tables. If the live database had no later writes, restore the verified full backup during maintenance using the host's supported restore procedure. If later writes exist, have a DBA restore only the affected RE tables from staging; preserve the later live writes and keep non-RE tables untouched. Do not import a full backup over a live database with newer writes.

Do not treat a table-count snapshot as a backup. A transaction can be rolled back only before commit and while the same session remains open; after commit, recovery requires the external backup.

## Proforma and invoice numbering verification

The current implementation does **not** produce the requested GST/non-GST starting numbers or reuse the proforma number for the invoice:

- [`getNextProformaNumber`](../../revenue_engen_server/re_controller/re_proposalController.js#L807) uses one `PROF` counter and `PROF-` prefix. Its function takes no argument, while [`createProforma`](../../revenue_engen_server/re_controller/re_proposalController.js#L1149) calls it with `is_gst`; the helper therefore does not separate GST from non-GST proformas. It reads/increments `re_proforma_counters`.
- In the proposal payment-to-invoice path, [`re_proposalController.js`](../../revenue_engen_server/re_controller/re_proposalController.js#L2182) selects the latest invoice number by `bill_type`; [`line 2186`](../../revenue_engen_server/re_controller/re_proposalController.js#L2186) defaults the first number to `"01"`. The second invoice-generation path repeats this pattern at [`line 2726`](../../revenue_engen_server/re_controller/re_proposalController.js#L2726) and [`line 2729`](../../revenue_engen_server/re_controller/re_proposalController.js#L2729).
- The legacy invoice path also selects the latest number from `re_invoice` by `bill_type` and starts at `"01"` when none exists: [`re_controller.js`](../../revenue_engen_server/re_controller/re_controller.js#L3364).
- None of these invoice paths copies the proforma's number. Deleting invoices makes the current invoice logic start at `"01"` for each bill type. Preserving `re_proforma_counters` means the next proforma continues from its existing shared `PROF` counter; clearing billing rows alone cannot make GST proformas start at 17, non-GST proformas at 185, or make related invoices reuse those numbers.

Thus, this cleanup migration deliberately does not change counters or code. The requested numbering behavior needs a separate, explicitly approved application/counter change before new documents are generated.
