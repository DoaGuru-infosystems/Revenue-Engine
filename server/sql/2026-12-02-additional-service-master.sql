-- Master Additional Services Catalog & Assignments Migration
-- Allows creating reusable Additional Services once and assigning them to multiple services/categories.
-- Uniqueness is enforced on (additional_service_name, amount) so the same name with a different amount is allowed.

CREATE TABLE IF NOT EXISTS `re_additional_service_master` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `additional_service_name` varchar(255) NOT NULL,
  `amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_master_addon_name_amount` (`additional_service_name`, `amount`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- If table already existed with old name-only unique index, swap to (additional_service_name, amount)
SET @old_idx_exists = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_additional_service_master'
    AND INDEX_NAME = 'uniq_master_addon_name'
);
SET @sql_drop_old_idx = IF(
  @old_idx_exists > 0,
  'ALTER TABLE `re_additional_service_master` DROP INDEX `uniq_master_addon_name`',
  'SELECT 1'
);
PREPARE stmt_drop_idx FROM @sql_drop_old_idx;
EXECUTE stmt_drop_idx;
DEALLOCATE PREPARE stmt_drop_idx;

SET @new_idx_exists = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_additional_service_master'
    AND INDEX_NAME = 'uniq_master_addon_name_amount'
);
SET @sql_add_new_idx = IF(
  @new_idx_exists = 0,
  'ALTER TABLE `re_additional_service_master` ADD UNIQUE KEY `uniq_master_addon_name_amount` (`additional_service_name`, `amount`)',
  'SELECT 1'
);
PREPARE stmt_add_idx FROM @sql_add_new_idx;
EXECUTE stmt_add_idx;
DEALLOCATE PREPARE stmt_add_idx;

-- Add master_id column to re_additional_services if not exists
SET @col_exists = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_additional_services'
    AND COLUMN_NAME = 'master_id'
);
SET @sql_add_col = IF(
  @col_exists = 0,
  'ALTER TABLE `re_additional_services` ADD COLUMN `master_id` int(11) DEFAULT NULL AFTER `id`, ADD KEY `idx_additional_services_master` (`master_id`)',
  'SELECT 1'
);
PREPARE stmt FROM @sql_add_col;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Seed master catalog from existing re_additional_services rows (deduplicated by name + amount)
INSERT IGNORE INTO `re_additional_service_master` (`additional_service_name`, `amount`, `created_at`)
SELECT TRIM(`additional_service_name`), `amount`, MIN(`created_at`)
FROM `re_additional_services`
WHERE `additional_service_name` IS NOT NULL AND TRIM(`additional_service_name`) <> ''
GROUP BY TRIM(`additional_service_name`), `amount`;

-- Link existing re_additional_services rows to their master record
UPDATE `re_additional_services` a
JOIN `re_additional_service_master` m
  ON LOWER(TRIM(a.`additional_service_name`)) = LOWER(TRIM(m.`additional_service_name`))
 AND a.`amount` = m.`amount`
SET a.`master_id` = m.`id`
WHERE a.`master_id` IS NULL;

-- Add FK with ON DELETE CASCADE if not exists
SET @fk_exists = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 're_additional_services'
    AND CONSTRAINT_NAME = 'fk_additional_services_master'
);
SET @sql_add_fk = IF(
  @fk_exists = 0,
  'ALTER TABLE `re_additional_services` ADD CONSTRAINT `fk_additional_services_master` FOREIGN KEY (`master_id`) REFERENCES `re_additional_service_master` (`id`) ON DELETE CASCADE',
  'SELECT 1'
);
PREPARE stmt_fk FROM @sql_add_fk;
EXECUTE stmt_fk;
DEALLOCATE PREPARE stmt_fk;
