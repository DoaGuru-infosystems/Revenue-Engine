-- EXECUTED on 2026-12-01 against local revenue_engine after approval and backup.
-- Historical execution record only; do not rerun. The old names are now renamed.
--
-- Verified target: local MariaDB 10.4.32, database revenue_engine.
-- Preflight showed 42 old tables and 0 target-name collisions.
-- This statement renames existing InnoDB tables; it does not drop, copy,
-- truncate, or alter their rows, columns, indexes, primary keys, or foreign keys.
-- The verified pre-migration backup is stored in the Copilot session files.

USE `revenue_engine`;

SELECT DATABASE() AS selected_database;

SELECT COUNT(*) AS old_table_count
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_TYPE = 'BASE TABLE'
  AND TABLE_NAME IN (
    'addtional_service', 'ads_campaign_details', 'ads_campaign_details_invoice',
    'amount_remaining', 'assign_quotation', 'calculator_transactions',
    'categories', 'client_requirement_links', 'complimentary',
    'complimentary_invoice', 'discount', 'discount_settings', 'editing_types',
    'invoice', 'invoice_client_notes', 'invoice_graphic', 'invoice_notes_data',
    'notes_bydefault', 'notes_data', 'plans_notes', 'plan_client_notes',
    'plan_data', 'plan_details', 'proposals', 'proposal_payment_records',
    'proposal_proforma', 'public_access_logs', 'quotation_status',
    'requirement_submissions', 'requirement_submission_items',
    'revenue_engine_ads', 'revenue_engine_client_details',
    'revenue_engine_employees', 'service_progress', 'services', 'team_members',
    'teams', 'workflow_payment_ledger', 'workflow_project_assignments',
    'workflow_remarks', 'workflow_strategy', 'workflow_task_assignments'
  );

SELECT COUNT(*) AS target_name_collisions
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_TYPE = 'BASE TABLE'
  AND TABLE_NAME IN (
    're_addtional_service', 're_ads_campaign_details',
    're_ads_campaign_details_invoice', 're_amount_remaining',
    're_assign_quotation', 're_calculator_transactions', 're_categories',
    're_client_requirement_links', 're_complimentary',
    're_complimentary_invoice', 're_discount', 're_discount_settings',
    're_editing_types', 're_invoice', 're_invoice_client_notes',
    're_invoice_graphic', 're_invoice_notes_data', 're_notes_bydefault',
    're_notes_data', 're_plans_notes', 're_plan_client_notes', 're_plan_data',
    're_plan_details', 're_proposals', 're_proposal_payment_records',
    're_proposal_proforma', 're_public_access_logs', 're_quotation_status',
    're_requirement_submissions', 're_requirement_submission_items',
    're_revenue_engine_ads', 're_revenue_engine_client_details',
    're_revenue_engine_employees', 're_service_progress', 're_services',
    're_team_members', 're_teams', 're_workflow_payment_ledger',
    're_workflow_project_assignments', 're_workflow_remarks',
    're_workflow_strategy', 're_workflow_task_assignments'
  );

-- Proceed only if the database is revenue_engine, old_table_count is 42,
-- and target_name_collisions is 0.
RENAME TABLE
  `addtional_service` TO `re_addtional_service`,
  `ads_campaign_details` TO `re_ads_campaign_details`,
  `ads_campaign_details_invoice` TO `re_ads_campaign_details_invoice`,
  `amount_remaining` TO `re_amount_remaining`,
  `assign_quotation` TO `re_assign_quotation`,
  `calculator_transactions` TO `re_calculator_transactions`,
  `categories` TO `re_categories`,
  `client_requirement_links` TO `re_client_requirement_links`,
  `complimentary` TO `re_complimentary`,
  `complimentary_invoice` TO `re_complimentary_invoice`,
  `discount` TO `re_discount`,
  `discount_settings` TO `re_discount_settings`,
  `editing_types` TO `re_editing_types`,
  `invoice` TO `re_invoice`,
  `invoice_client_notes` TO `re_invoice_client_notes`,
  `invoice_graphic` TO `re_invoice_graphic`,
  `invoice_notes_data` TO `re_invoice_notes_data`,
  `notes_bydefault` TO `re_notes_bydefault`,
  `notes_data` TO `re_notes_data`,
  `plans_notes` TO `re_plans_notes`,
  `plan_client_notes` TO `re_plan_client_notes`,
  `plan_data` TO `re_plan_data`,
  `plan_details` TO `re_plan_details`,
  `proposals` TO `re_proposals`,
  `proposal_payment_records` TO `re_proposal_payment_records`,
  `proposal_proforma` TO `re_proposal_proforma`,
  `public_access_logs` TO `re_public_access_logs`,
  `quotation_status` TO `re_quotation_status`,
  `requirement_submissions` TO `re_requirement_submissions`,
  `requirement_submission_items` TO `re_requirement_submission_items`,
  `revenue_engine_ads` TO `re_revenue_engine_ads`,
  `revenue_engine_client_details` TO `re_revenue_engine_client_details`,
  `revenue_engine_employees` TO `re_revenue_engine_employees`,
  `service_progress` TO `re_service_progress`,
  `services` TO `re_services`,
  `team_members` TO `re_team_members`,
  `teams` TO `re_teams`,
  `workflow_payment_ledger` TO `re_workflow_payment_ledger`,
  `workflow_project_assignments` TO `re_workflow_project_assignments`,
  `workflow_remarks` TO `re_workflow_remarks`,
  `workflow_strategy` TO `re_workflow_strategy`,
  `workflow_task_assignments` TO `re_workflow_task_assignments`;
