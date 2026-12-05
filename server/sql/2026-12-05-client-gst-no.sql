-- Idempotent migration to store client GST number on Client master, Proforma, and Balance Proforma
-- Ensures GST Proforma, Balance Proforma, and Final GST Invoice display Client GST consistently.

-- 1. re_revenue_engine_client_details.client_gst_no
SET @col_client_gst = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_revenue_engine_client_details'
    AND COLUMN_NAME = 'client_gst_no'
);
SET @sql_client_gst = IF(
  @col_client_gst = 0,
  'ALTER TABLE `re_revenue_engine_client_details` ADD COLUMN `client_gst_no` varchar(50) DEFAULT NULL AFTER `address`',
  'SELECT 1'
);
PREPARE stmt_cg FROM @sql_client_gst;
EXECUTE stmt_cg;
DEALLOCATE PREPARE stmt_cg;

-- 2. re_proposal_proforma.client_gst_no
SET @col_prof_gst = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_proposal_proforma'
    AND COLUMN_NAME = 'client_gst_no'
);
SET @sql_prof_gst = IF(
  @col_prof_gst = 0,
  'ALTER TABLE `re_proposal_proforma` ADD COLUMN `client_gst_no` varchar(50) DEFAULT NULL AFTER `is_gst`',
  'SELECT 1'
);
PREPARE stmt_pg FROM @sql_prof_gst;
EXECUTE stmt_pg;
DEALLOCATE PREPARE stmt_pg;

-- 3. re_balance_proforma.client_gst_no
SET @col_bal_gst = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_balance_proforma'
    AND COLUMN_NAME = 'client_gst_no'
);
SET @sql_bal_gst = IF(
  @col_bal_gst = 0,
  'ALTER TABLE `re_balance_proforma` ADD COLUMN `client_gst_no` varchar(50) DEFAULT NULL AFTER `is_gst`',
  'SELECT 1'
);
PREPARE stmt_bg FROM @sql_bal_gst;
EXECUTE stmt_bg;
DEALLOCATE PREPARE stmt_bg;
