-- Schema-only migration for the server dump database.
-- The dump contains `calculator_transactions`, but not the exact local name
-- `re_calculator_transactions`. This creates only the missing table; it copies
-- no data and does not alter the legacy table.
-- The local table currently has 0 rows and is marked retired in the code.
-- Apply only if the server must match the local table names exactly.

USE `siarasys_dmcalculator`;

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
