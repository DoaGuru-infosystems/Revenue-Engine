-- EXECUTED on 2026-12-01 against local revenue_engine after approval and backup.
-- Historical execution record only; no need to rerun.
--
-- Includes repository-defined missing schema plus one explicitly inferred
-- catalog-table definition. The prefix rename completed first.
-- Uses MariaDB IF NOT EXISTS syntax verified against local MariaDB 10.4.32.

USE `revenue_engine`;

-- 2026-09-12 / 2026-09-13 balance proforma migrations, consolidated with
-- 2026-10-14 adjustment columns and 2026-10-17 previous-balance column.
CREATE TABLE IF NOT EXISTS `re_balance_proforma` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `balance_number` INT NOT NULL,
  `balance_proforma_number` VARCHAR(50) NOT NULL,
  `source_proforma_id` INT NOT NULL,
  `client_id` INT NOT NULL,
  `is_gst` TINYINT(1) DEFAULT 0,
  `pricing_snapshot` LONGTEXT,
  `ads_snapshot` LONGTEXT,
  `discount_snapshot` TEXT,
  `notes_snapshot` LONGTEXT,
  `terms_snapshot` LONGTEXT,
  `remarks_snapshot` TEXT,
  `client_instructions_snapshot` TEXT,
  `duration_start_date` DATE,
  `duration_end_date` DATE,
  `show_google_ad` TINYINT(1) DEFAULT 1,
  `show_meta_ad` TINYINT(1) DEFAULT 1,
  `total_amount` DECIMAL(12,2) DEFAULT 0.00,
  `received_amount` DECIMAL(12,2) DEFAULT 0.00,
  `current_balance` DECIMAL(12,2) DEFAULT 0.00,
  `previous_balance_amount` DECIMAL(10,2) DEFAULT 0,
  `adjustment_amount` DECIMAL(10,2) DEFAULT 0,
  `adjustment_snapshot` TEXT DEFAULT NULL,
  `created_by` VARCHAR(200),
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_source_proforma` (`source_proforma_id`),
  INDEX `idx_client` (`client_id`),
  INDEX `idx_balance_number` (`balance_number`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2026-09-13 and 2026-10 quotation migration counter tables and seeds.
CREATE TABLE IF NOT EXISTS `re_proforma_counters` (
  `counter_type` VARCHAR(50) NOT NULL PRIMARY KEY,
  `current_number` INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO `re_proforma_counters` (`counter_type`, `current_number`)
VALUES ('PROF', 0), ('BAL_PROF', 0), ('QTN', 0);

-- 2026-09-13, 2026-10-14, 2026-10-17, 2026-10-24, and 2026-10 quotation
-- column changes. Existing local columns were checked before preparing these.
ALTER TABLE `re_proposal_proforma`
  ADD COLUMN IF NOT EXISTS `proforma_number` VARCHAR(50) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `payment_status` VARCHAR(50) DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS `ads_snapshot` LONGTEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `discount_snapshot` TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `adjustment_amount` DECIMAL(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `adjustment_snapshot` TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `previous_balance_amount` DECIMAL(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `is_carried_forward` TINYINT(1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `carried_into_proforma_id` INT(11) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `service_amount` DECIMAL(12,2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS `ad_budget_amount` DECIMAL(12,2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS `quotation_id` INT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `assigned_team` VARCHAR(255) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `meeting_status` ENUM('pending','done','rescheduled','cancelled') DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS `meeting_rescheduled_date` DATE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `last_meeting_reminder_sent_at` DATETIME DEFAULT NULL;

ALTER TABLE `re_proposal_proforma`
  ADD INDEX IF NOT EXISTS `idx_proforma_number` (`proforma_number`),
  ADD INDEX IF NOT EXISTS `idx_pf_quotation_id` (`quotation_id`);

ALTER TABLE `re_proposals`
  MODIFY COLUMN `status` ENUM(
    'draft',
    'approved',
    'sent',
    'proforma_generated',
    'proforma_sent',
    'payment_awaited',
    'payment_received',
    'partially_paid',
    'invoiced',
    'submitted',
    'admin_reviewed',
    'client_sent',
    'client_approved',
    'client_rejected',
    'changes',
    'rejected'
  ) DEFAULT 'draft';

-- 2026-10-14 and 2026-10-17 invoice columns.
ALTER TABLE `re_invoice`
  ADD COLUMN IF NOT EXISTS `adjustment_amount` DECIMAL(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `adjustment_snapshot` TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `previous_balance_amount` DECIMAL(10,2) DEFAULT 0;

-- 2026-10-17 additional-service snapshots.
ALTER TABLE `re_complimentary`
  ADD COLUMN IF NOT EXISTS `additional_services` TEXT DEFAULT NULL;

ALTER TABLE `re_complimentary_invoice`
  ADD COLUMN IF NOT EXISTS `additional_services` TEXT DEFAULT NULL;

ALTER TABLE `re_invoice_graphic`
  ADD COLUMN IF NOT EXISTS `additional_services` TEXT DEFAULT NULL;

-- 2026-10-24 payment realization amount.
ALTER TABLE `re_proposal_payment_records`
  ADD COLUMN IF NOT EXISTS `realized_service_amount` DECIMAL(15,2) DEFAULT 0.00;

-- 2026-10-16 meeting reminder configuration table.
CREATE TABLE IF NOT EXISTS `message_notification` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `role` ENUM('owner', 'manager', 'team_lead', 'api_config') NOT NULL,
  `team_name` VARCHAR(255) DEFAULT NULL,
  `name` VARCHAR(255) DEFAULT NULL,
  `email` VARCHAR(255) DEFAULT NULL,
  `phone_number` VARCHAR(50) DEFAULT NULL,
  `designation` VARCHAR(255) DEFAULT NULL,
  `api_endpoint` TEXT DEFAULT NULL,
  `api_token` TEXT DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 2026-10-31 Revenue Engine to Smart Factory sync and webhook tables.
CREATE TABLE IF NOT EXISTS `re_project_sync` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `proforma_id` INT(11) NOT NULL,
  `txn_id` VARCHAR(255) DEFAULT NULL,
  `sf_project_id` VARCHAR(100) DEFAULT NULL,
  `assigned_by_employee_id` INT(11) NOT NULL,
  `assigned_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `current_status` VARCHAR(100) DEFAULT 'assigned',
  `last_status_update_at` TIMESTAMP NULL DEFAULT NULL,
  `last_status_payload` LONGTEXT DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_proforma` (`proforma_id`),
  CONSTRAINT `fk_rps_proforma`
    FOREIGN KEY (`proforma_id`) REFERENCES `re_proposal_proforma` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rps_employee`
    FOREIGN KEY (`assigned_by_employee_id`) REFERENCES `re_revenue_engine_employees` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `re_webhook_outbox` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `event_type` VARCHAR(100) NOT NULL,
  `payload` LONGTEXT NOT NULL,
  `status` ENUM('pending','sent','failed') DEFAULT 'pending',
  `attempts` INT(11) DEFAULT 0,
  `last_error` TEXT DEFAULT NULL,
  `idempotency_key` VARCHAR(255) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_idempotency` (`idempotency_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `re_webhook_inbox_log` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `event_type` VARCHAR(100) NOT NULL,
  `idempotency_key` VARCHAR(255) NOT NULL,
  `payload` LONGTEXT NOT NULL,
  `received_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `processed` TINYINT(1) DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_in_idempotency` (`idempotency_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `re_project_sync_tasks` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `project_sync_id` INT(11) NOT NULL,
  `sf_task_id` VARCHAR(100) DEFAULT NULL,
  `task_name` VARCHAR(255) NOT NULL,
  `task_description` TEXT DEFAULT NULL,
  `assigned_to_name` VARCHAR(255) DEFAULT NULL,
  `assigned_to_role` VARCHAR(100) DEFAULT NULL,
  `deadline` DATE DEFAULT NULL,
  `status` VARCHAR(100) DEFAULT 'pending',
  `last_updated_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_project_sync` (`project_sync_id`),
  CONSTRAINT `fk_rpst_project_sync`
    FOREIGN KEY (`project_sync_id`) REFERENCES `re_project_sync` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 2026-10 quotation flow tables.
CREATE TABLE IF NOT EXISTS `re_quotation` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `client_id` INT NOT NULL,
  `quotation_number` VARCHAR(50) NOT NULL,
  `txn_id` VARCHAR(100) NOT NULL,
  `status` ENUM(
    'draft','sent','approved','changes','rejected',
    'client_approved','proforma_generated',
    'payment_awaited','partially_paid','paid','invoiced'
  ) DEFAULT 'draft',
  `grand_total_excl_gst` DECIMAL(12,2) DEFAULT 0.00,
  `discount_json` TEXT DEFAULT NULL,
  `notes_json` LONGTEXT DEFAULT NULL,
  `created_by` VARCHAR(200),
  `public_token_hash` VARCHAR(64) DEFAULT NULL,
  `public_token_expires` DATETIME DEFAULT NULL,
  `public_snapshot_json` LONGTEXT DEFAULT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_qtn_client` (`client_id`),
  INDEX `idx_qtn_status` (`status`),
  INDEX `idx_qtn_txn` (`txn_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `re_quotation_services` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `quotation_id` INT NOT NULL,
  `service_name` VARCHAR(255) DEFAULT NULL,
  `category_name` VARCHAR(255) DEFAULT NULL,
  `editing_type_name` VARCHAR(255) DEFAULT NULL,
  `editing_type_amount` DECIMAL(12,2) DEFAULT 0.00,
  `quantity` INT DEFAULT 1,
  `additional_services` LONGTEXT DEFAULT NULL,
  `total_amount` DECIMAL(12,2) DEFAULT 0.00,
  `source` VARCHAR(50) DEFAULT 'graphic',
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_qsvc_quotation` (`quotation_id`),
  CONSTRAINT `fk_qsvc_quotation`
    FOREIGN KEY (`quotation_id`) REFERENCES `re_quotation` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `re_quotation_ads` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `quotation_id` INT NOT NULL,
  `category_name` VARCHAR(255) DEFAULT NULL,
  `budget` DECIMAL(12,2) DEFAULT 0.00,
  `percent` DECIMAL(5,2) DEFAULT 0.00,
  `charge` DECIMAL(12,2) DEFAULT 0.00,
  `total` DECIMAL(12,2) DEFAULT 0.00,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_qads_quotation` (`quotation_id`),
  CONSTRAINT `fk_qads_quotation`
    FOREIGN KEY (`quotation_id`) REFERENCES `re_quotation` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Inferred catalog table: active controller SQL establishes the required fields;
-- service/category IDs match the existing integer keys. No repository CREATE
-- definition exists; the approved types and indexes are recorded here.
CREATE TABLE IF NOT EXISTS `re_additional_services` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `service_id` INT NOT NULL,
  `category_id` INT DEFAULT NULL,
  `category_name` VARCHAR(255) DEFAULT NULL,
  `additional_service_name` VARCHAR(255) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `created_at` DATETIME NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_additional_services_service` (`service_id`),
  KEY `idx_additional_services_category` (`category_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
