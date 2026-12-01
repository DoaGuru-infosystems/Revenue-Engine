-- REVIEW-ONLY migration for the supplied siarasys_dmcalculator dump.
-- This file has NOT been executed. It does not connect to a database.
--
-- Scope:
--   * Create the one RE table missing from the supplied dump but present in the
--     reviewed local schema: re_calculator_transactions.
--   * Delete rows from the 35 RE transaction/intake/detail/log tables listed below.
--   * Preserve all non-re_ tables and all RE clients, employees, catalogs,
--     plans, default notes, configuration, teams, and numbering counters.
--   * No DROP, TRUNCATE, ALTER, UPDATE, data copy, or automatic COMMIT is performed.
--
-- Before use:
--   1. Take and verify a full database backup (see the companion review report).
--   2. Pause RE writes, reminder/sync jobs, and webhook workers.
--   3. Run the initial read-only preflight first. Review it before running the
--      CREATE TABLE statement, which is a separate schema step.
--   4. After creation, verify the table and rerun counts. Stop if the live schema
--      differs from the supplied dump, any target count
--      differs from the reviewed snapshot without explanation, or the outbox
--      contains pending events.
--   5. After the deletes, verify every target count is zero and preserved counts
--      are unchanged. Then manually run COMMIT. Otherwise run ROLLBACK.
--   6. Do not use "Run All": run the preflight, CREATE statement, and transaction
--      section as separate steps. CREATE TABLE implicitly commits in MariaDB.
--
-- Snapshot source: server/siarasys_dmcalculator.sql (MariaDB 10.6.28 metadata).
-- The reviewed dump contains 51 RE-prefixed tables; all are InnoDB. The reviewed
-- local RE schema has one additional table, re_calculator_transactions.
-- Planned existing tables currently contain 228 rows in the dump; the newly
-- created re_calculator_transactions table starts empty. Recheck live counts.

USE `siarasys_dmcalculator`;

SELECT DATABASE() AS selected_database, @@hostname AS connected_host, VERSION() AS server_version;

-- Initial schema/engine preflight: the supplied dump has 51 RE-prefixed tables.
-- If re_calculator_transactions already exists, expect 52; verify its schema.
-- All existing RE tables should be InnoDB.
SELECT TABLE_NAME, ENGINE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND LEFT(TABLE_NAME, 3) = 're_'
ORDER BY TABLE_NAME;

-- FK preflight: compare with the 25 RE-related FK edges documented in the report.
-- Stop if any non-RE table references an RE table or if an edge differs.
SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND REFERENCED_TABLE_NAME IS NOT NULL
  AND (LEFT(TABLE_NAME, 3) = 're_' OR LEFT(REFERENCED_TABLE_NAME, 3) = 're_')
ORDER BY TABLE_NAME, COLUMN_NAME;

-- Schema sync step: this table exists in the reviewed local schema but not in
-- the supplied live dump. The local table had 0 rows. This creates only its
-- schema; it does not rename/read/copy/delete from legacy calculator_transactions.
-- CREATE TABLE implicitly commits; run this only after reviewing the preflight.
CREATE TABLE IF NOT EXISTS `re_calculator_transactions` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `txn_id` VARCHAR(100) DEFAULT NULL,
  `client_id` INT(11) DEFAULT NULL,
  `service_name` VARCHAR(255) DEFAULT NULL,
  `category_name` VARCHAR(255) DEFAULT NULL,
  `editing_type_id` INT(100) DEFAULT NULL,
  `editing_type_name` VARCHAR(255) DEFAULT NULL,
  `editing_type_amount` VARCHAR(100) DEFAULT NULL,
  `quantity` VARCHAR(100) DEFAULT NULL,
  `include_content_posting` VARCHAR(50) DEFAULT NULL,
  `include_thumbnail_creation` VARCHAR(50) DEFAULT NULL,
  `total_amount` VARCHAR(100) DEFAULT NULL,
  `employee` VARCHAR(250) DEFAULT NULL,
  `plan_name` VARCHAR(255) NOT NULL DEFAULT 'Customise	',
  `created_at` VARCHAR(100) DEFAULT NULL,
  `include_youtube_video_posting` DECIMAL(10,2) DEFAULT 0.00,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Confirm the table exists and inspect its schema before proceeding.
SELECT TABLE_NAME, ENGINE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 're_calculator_transactions';

-- After creation, expect 52 RE-prefixed tables (all InnoDB).
SELECT COUNT(*) AS re_table_count
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND LEFT(TABLE_NAME, 3) = 're_';

SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 're_calculator_transactions'
ORDER BY ORDINAL_POSITION;

-- Before-count snapshot. Compare with the companion report and save the output.
SELECT 're_calculator_transactions' AS table_name, COUNT(*) AS row_count FROM re_calculator_transactions
UNION ALL SELECT 're_addtional_service', COUNT(*) FROM re_addtional_service
UNION ALL SELECT 're_ads_campaign_details', COUNT(*) FROM re_ads_campaign_details
UNION ALL SELECT 're_ads_campaign_details_invoice', COUNT(*) FROM re_ads_campaign_details_invoice
UNION ALL SELECT 're_amount_remaining', COUNT(*) FROM re_amount_remaining
UNION ALL SELECT 're_assign_quotation', COUNT(*) FROM re_assign_quotation
UNION ALL SELECT 're_balance_proforma', COUNT(*) FROM re_balance_proforma
UNION ALL SELECT 're_client_requirement_links', COUNT(*) FROM re_client_requirement_links
UNION ALL SELECT 're_complimentary', COUNT(*) FROM re_complimentary
UNION ALL SELECT 're_complimentary_invoice', COUNT(*) FROM re_complimentary_invoice
UNION ALL SELECT 're_discount', COUNT(*) FROM re_discount
UNION ALL SELECT 're_invoice', COUNT(*) FROM re_invoice
UNION ALL SELECT 're_invoice_client_notes', COUNT(*) FROM re_invoice_client_notes
UNION ALL SELECT 're_invoice_graphic', COUNT(*) FROM re_invoice_graphic
UNION ALL SELECT 're_plan_client_notes', COUNT(*) FROM re_plan_client_notes
UNION ALL SELECT 're_project_sync', COUNT(*) FROM re_project_sync
UNION ALL SELECT 're_project_sync_tasks', COUNT(*) FROM re_project_sync_tasks
UNION ALL SELECT 're_proposal_payment_records', COUNT(*) FROM re_proposal_payment_records
UNION ALL SELECT 're_proposal_proforma', COUNT(*) FROM re_proposal_proforma
UNION ALL SELECT 're_proposals', COUNT(*) FROM re_proposals
UNION ALL SELECT 're_public_access_logs', COUNT(*) FROM re_public_access_logs
UNION ALL SELECT 're_quotation', COUNT(*) FROM re_quotation
UNION ALL SELECT 're_quotation_ads', COUNT(*) FROM re_quotation_ads
UNION ALL SELECT 're_quotation_services', COUNT(*) FROM re_quotation_services
UNION ALL SELECT 're_quotation_status', COUNT(*) FROM re_quotation_status
UNION ALL SELECT 're_requirement_submission_items', COUNT(*) FROM re_requirement_submission_items
UNION ALL SELECT 're_requirement_submissions', COUNT(*) FROM re_requirement_submissions
UNION ALL SELECT 're_service_progress', COUNT(*) FROM re_service_progress
UNION ALL SELECT 're_webhook_inbox_log', COUNT(*) FROM re_webhook_inbox_log
UNION ALL SELECT 're_webhook_outbox', COUNT(*) FROM re_webhook_outbox
UNION ALL SELECT 're_workflow_payment_ledger', COUNT(*) FROM re_workflow_payment_ledger
UNION ALL SELECT 're_workflow_project_assignments', COUNT(*) FROM re_workflow_project_assignments
UNION ALL SELECT 're_workflow_remarks', COUNT(*) FROM re_workflow_remarks
UNION ALL SELECT 're_workflow_strategy', COUNT(*) FROM re_workflow_strategy
UNION ALL SELECT 're_workflow_task_assignments', COUNT(*) FROM re_workflow_task_assignments
ORDER BY table_name;

-- Pending webhook events must be reviewed before cleanup; do not proceed if any
-- pending row exists. This query exposes counts/status only, not payloads.
SELECT status, COUNT(*) AS row_count
FROM re_webhook_outbox
GROUP BY status
ORDER BY status;

-- Preserved-table baseline. Save this output too; post-delete counts must match.
SELECT 're_additional_services' AS table_name, COUNT(*) AS row_count FROM re_additional_services
UNION ALL SELECT 're_categories', COUNT(*) FROM re_categories
UNION ALL SELECT 're_discount_settings', COUNT(*) FROM re_discount_settings
UNION ALL SELECT 're_editing_types', COUNT(*) FROM re_editing_types
UNION ALL SELECT 're_invoice_notes_data', COUNT(*) FROM re_invoice_notes_data
UNION ALL SELECT 're_notes_bydefault', COUNT(*) FROM re_notes_bydefault
UNION ALL SELECT 're_notes_data', COUNT(*) FROM re_notes_data
UNION ALL SELECT 're_plan_data', COUNT(*) FROM re_plan_data
UNION ALL SELECT 're_plan_details', COUNT(*) FROM re_plan_details
UNION ALL SELECT 're_plans_notes', COUNT(*) FROM re_plans_notes
UNION ALL SELECT 're_proforma_counters', COUNT(*) FROM re_proforma_counters
UNION ALL SELECT 're_revenue_engine_ads', COUNT(*) FROM re_revenue_engine_ads
UNION ALL SELECT 're_revenue_engine_client_details', COUNT(*) FROM re_revenue_engine_client_details
UNION ALL SELECT 're_revenue_engine_employees', COUNT(*) FROM re_revenue_engine_employees
UNION ALL SELECT 're_services', COUNT(*) FROM re_services
UNION ALL SELECT 're_team_members', COUNT(*) FROM re_team_members
UNION ALL SELECT 're_teams', COUNT(*) FROM re_teams
ORDER BY table_name;

-- END READ-ONLY PREFLIGHT. Review all outputs before proceeding.
-- Run only the section starting at START TRANSACTION after approving the checks.

-- The transaction begins only after the read-only preflight has been reviewed.
START TRANSACTION;

-- Dependent project-sync children and records first.
DELETE FROM re_project_sync_tasks;
DELETE FROM re_project_sync;

-- Requirement intake hierarchy: items -> submissions -> public links.
DELETE FROM re_requirement_submission_items;
DELETE FROM re_requirement_submissions;
DELETE FROM re_client_requirement_links;

-- Quotation children and status before quotation headers.
DELETE FROM re_quotation_ads;
DELETE FROM re_quotation_services;
DELETE FROM re_quotation_status;

-- Transaction-specific notes, workflow/payment state, assignment and line data.
DELETE FROM re_invoice_client_notes;
DELETE FROM re_plan_client_notes;
DELETE FROM re_workflow_task_assignments;
DELETE FROM re_workflow_strategy;
DELETE FROM re_workflow_project_assignments;
DELETE FROM re_workflow_payment_ledger;
DELETE FROM re_workflow_remarks;
DELETE FROM re_service_progress;
DELETE FROM re_assign_quotation;
DELETE FROM re_calculator_transactions;
DELETE FROM re_discount;
DELETE FROM re_amount_remaining;
DELETE FROM re_addtional_service;
DELETE FROM re_ads_campaign_details_invoice;
DELETE FROM re_ads_campaign_details;
DELETE FROM re_complimentary_invoice;
DELETE FROM re_complimentary;
DELETE FROM re_invoice_graphic;

-- RE document access/integration logs are transaction-specific, not templates.
DELETE FROM re_public_access_logs;
DELETE FROM re_webhook_inbox_log;
DELETE FROM re_webhook_outbox;

-- Billing dependencies: invoices/payment rows and balance proformas before
-- source proformas/proposals. re_invoice FKs use ON DELETE SET NULL; the rows
-- are intentionally removed rather than retained with null source IDs.
DELETE FROM re_invoice;
DELETE FROM re_proposal_payment_records;
DELETE FROM re_balance_proforma;
DELETE FROM re_proposal_proforma;
DELETE FROM re_proposals;

-- Proforma quotations are linked by quotation_id in application code (no FK).
DELETE FROM re_quotation;

-- Post-delete check inside the still-open transaction.
-- Every target table below must return 0 before deciding to COMMIT.
SELECT 're_calculator_transactions' AS table_name, COUNT(*) AS row_count FROM re_calculator_transactions
UNION ALL SELECT 're_addtional_service', COUNT(*) FROM re_addtional_service
UNION ALL SELECT 're_ads_campaign_details', COUNT(*) FROM re_ads_campaign_details
UNION ALL SELECT 're_ads_campaign_details_invoice', COUNT(*) FROM re_ads_campaign_details_invoice
UNION ALL SELECT 're_amount_remaining', COUNT(*) FROM re_amount_remaining
UNION ALL SELECT 're_assign_quotation', COUNT(*) FROM re_assign_quotation
UNION ALL SELECT 're_balance_proforma', COUNT(*) FROM re_balance_proforma
UNION ALL SELECT 're_client_requirement_links', COUNT(*) FROM re_client_requirement_links
UNION ALL SELECT 're_complimentary', COUNT(*) FROM re_complimentary
UNION ALL SELECT 're_complimentary_invoice', COUNT(*) FROM re_complimentary_invoice
UNION ALL SELECT 're_discount', COUNT(*) FROM re_discount
UNION ALL SELECT 're_invoice', COUNT(*) FROM re_invoice
UNION ALL SELECT 're_invoice_client_notes', COUNT(*) FROM re_invoice_client_notes
UNION ALL SELECT 're_invoice_graphic', COUNT(*) FROM re_invoice_graphic
UNION ALL SELECT 're_plan_client_notes', COUNT(*) FROM re_plan_client_notes
UNION ALL SELECT 're_project_sync', COUNT(*) FROM re_project_sync
UNION ALL SELECT 're_project_sync_tasks', COUNT(*) FROM re_project_sync_tasks
UNION ALL SELECT 're_proposal_payment_records', COUNT(*) FROM re_proposal_payment_records
UNION ALL SELECT 're_proposal_proforma', COUNT(*) FROM re_proposal_proforma
UNION ALL SELECT 're_proposals', COUNT(*) FROM re_proposals
UNION ALL SELECT 're_public_access_logs', COUNT(*) FROM re_public_access_logs
UNION ALL SELECT 're_quotation', COUNT(*) FROM re_quotation
UNION ALL SELECT 're_quotation_ads', COUNT(*) FROM re_quotation_ads
UNION ALL SELECT 're_quotation_services', COUNT(*) FROM re_quotation_services
UNION ALL SELECT 're_quotation_status', COUNT(*) FROM re_quotation_status
UNION ALL SELECT 're_requirement_submission_items', COUNT(*) FROM re_requirement_submission_items
UNION ALL SELECT 're_requirement_submissions', COUNT(*) FROM re_requirement_submissions
UNION ALL SELECT 're_service_progress', COUNT(*) FROM re_service_progress
UNION ALL SELECT 're_webhook_inbox_log', COUNT(*) FROM re_webhook_inbox_log
UNION ALL SELECT 're_webhook_outbox', COUNT(*) FROM re_webhook_outbox
UNION ALL SELECT 're_workflow_payment_ledger', COUNT(*) FROM re_workflow_payment_ledger
UNION ALL SELECT 're_workflow_project_assignments', COUNT(*) FROM re_workflow_project_assignments
UNION ALL SELECT 're_workflow_remarks', COUNT(*) FROM re_workflow_remarks
UNION ALL SELECT 're_workflow_strategy', COUNT(*) FROM re_workflow_strategy
UNION ALL SELECT 're_workflow_task_assignments', COUNT(*) FROM re_workflow_task_assignments
ORDER BY table_name;

-- Preserved-table verification: compare these counts with the pre-cleanup counts.
SELECT 're_additional_services' AS table_name, COUNT(*) AS row_count FROM re_additional_services
UNION ALL SELECT 're_categories', COUNT(*) FROM re_categories
UNION ALL SELECT 're_discount_settings', COUNT(*) FROM re_discount_settings
UNION ALL SELECT 're_editing_types', COUNT(*) FROM re_editing_types
UNION ALL SELECT 're_invoice_notes_data', COUNT(*) FROM re_invoice_notes_data
UNION ALL SELECT 're_notes_bydefault', COUNT(*) FROM re_notes_bydefault
UNION ALL SELECT 're_notes_data', COUNT(*) FROM re_notes_data
UNION ALL SELECT 're_plan_data', COUNT(*) FROM re_plan_data
UNION ALL SELECT 're_plan_details', COUNT(*) FROM re_plan_details
UNION ALL SELECT 're_plans_notes', COUNT(*) FROM re_plans_notes
UNION ALL SELECT 're_proforma_counters', COUNT(*) FROM re_proforma_counters
UNION ALL SELECT 're_revenue_engine_ads', COUNT(*) FROM re_revenue_engine_ads
UNION ALL SELECT 're_revenue_engine_client_details', COUNT(*) FROM re_revenue_engine_client_details
UNION ALL SELECT 're_revenue_engine_employees', COUNT(*) FROM re_revenue_engine_employees
UNION ALL SELECT 're_services', COUNT(*) FROM re_services
UNION ALL SELECT 're_team_members', COUNT(*) FROM re_team_members
UNION ALL SELECT 're_teams', COUNT(*) FROM re_teams
ORDER BY table_name;

-- COMMIT is deliberately manual:
--   If every target count is 0 and preserved counts match: COMMIT;
--   If any check fails or any unexpected behavior occurs: ROLLBACK;
-- Do not close this SQL session before choosing one.
