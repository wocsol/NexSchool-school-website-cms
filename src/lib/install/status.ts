import type { Pool } from "mysql2/promise";
import mysql from "mysql2/promise";
import {
  hasDatabaseConfig,
  normalizeDatabaseConfig,
  type DatabaseConfigInput,
} from "@/lib/install/databaseConfig";

export type DatabaseReadiness = {
  configured: boolean;
  reachable: boolean;
  readyForFreshInstall: boolean;
  host: string;
  port: string;
  database: string;
  tableCount: number | null;
  sampleTables: string[];
  reason:
    | "ready_empty_database"
    | "existing_tables_detected"
    | "db_unreachable"
    | "missing_db_config"
    | "table_scan_failed";
  message: string;
  checkedAt: string;
};

export type InstallationStatus = {
  complete: boolean;
  dbConfigured: boolean;
  dbReachable: boolean;
  reason:
    | "complete"
    | "db_unreachable"
    | "missing_db_config"
    | "not_installed"
    | "settings_table_missing"
    | "status_unreadable";
  message: string;
  checkedAt: string;
};

function getErrorCode(error: unknown) {
  return typeof error === "object" && error && "code" in error
    ? String((error as { code?: string }).code || "")
    : "";
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Database status could not be checked.";
}

function createInstallerDatabasePool(input?: DatabaseConfigInput) {
  const config = normalizeDatabaseConfig(input);

  return mysql.createPool({
    host: config.host,
    port: Number(config.port || 3306),
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
  });
}

async function getSettingsKeyColumn(activePool: Pool) {
  const [rows] = await activePool.execute(
    `SELECT COLUMN_NAME AS columnName
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'settings'
       AND COLUMN_NAME IN ('field_name', 'name')
     ORDER BY FIELD(COLUMN_NAME, 'field_name', 'name')
     LIMIT 1`,
  );
  const [row] = Array.isArray(rows) ? (rows as Array<{ columnName?: string }>) : [];

  return row?.columnName || "";
}

export async function getDatabaseReadiness(input?: DatabaseConfigInput): Promise<DatabaseReadiness> {
  const checkedAt = new Date().toISOString();
  const config = normalizeDatabaseConfig(input);

  if (!hasDatabaseConfig(config)) {
    return {
      configured: false,
      reachable: false,
      readyForFreshInstall: false,
      host: config.host,
      port: config.port,
      database: config.database,
      tableCount: null,
      sampleTables: [],
      reason: "missing_db_config",
      message: "Database connection details are required.",
      checkedAt,
    };
  }

  const activePool = createInstallerDatabasePool(config);

  try {
    try {
      await activePool.execute("SELECT 1");
    } catch (error) {
      return {
        configured: true,
        reachable: false,
        readyForFreshInstall: false,
        host: config.host,
        port: config.port,
        database: config.database,
        tableCount: null,
        sampleTables: [],
        reason: "db_unreachable",
        message: getErrorMessage(error),
        checkedAt,
      };
    }

    try {
      const [countRows] = await activePool.execute(
        `SELECT COUNT(*) AS tableCount
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()`,
      );
      const [tableRows] = await activePool.execute(
        `SELECT TABLE_NAME AS tableName
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME
         LIMIT 12`,
      );
      const countRow = Array.isArray(countRows)
        ? (countRows as Array<{ tableCount?: number | string }>)[0]
        : undefined;
      const tableCount = Number(countRow?.tableCount || 0);
      const sampleTables = Array.isArray(tableRows)
        ? (tableRows as Array<{ tableName?: string }>)
            .map((row) => String(row.tableName || ""))
            .filter(Boolean)
        : [];
      const readyForFreshInstall = tableCount === 0;

      return {
        configured: true,
        reachable: true,
        readyForFreshInstall,
        host: config.host,
        port: config.port,
        database: config.database,
        tableCount,
        sampleTables,
        reason: readyForFreshInstall ? "ready_empty_database" : "existing_tables_detected",
        message: readyForFreshInstall
          ? "Database is reachable and empty."
          : `Database is reachable, but ${tableCount} existing table${tableCount === 1 ? "" : "s"} were found.`,
        checkedAt,
      };
    } catch (error) {
      return {
        configured: true,
        reachable: true,
        readyForFreshInstall: false,
        host: config.host,
        port: config.port,
        database: config.database,
        tableCount: null,
        sampleTables: [],
        reason: "table_scan_failed",
        message: getErrorMessage(error),
        checkedAt,
      };
    }
  } finally {
    await activePool.end();
  }
}

export async function getInstallationStatus(input?: DatabaseConfigInput): Promise<InstallationStatus> {
  const checkedAt = new Date().toISOString();
  const config = normalizeDatabaseConfig(input);

  if (!hasDatabaseConfig(config)) {
    return {
      complete: false,
      dbConfigured: false,
      dbReachable: false,
      reason: "missing_db_config",
      message: "Database connection details are required.",
      checkedAt,
    };
  }

  const activePool = createInstallerDatabasePool(config);

  try {
    try {
      await activePool.execute("SELECT 1");
    } catch (error) {
      return {
        complete: false,
        dbConfigured: true,
        dbReachable: false,
        reason: "db_unreachable",
        message: getErrorMessage(error),
        checkedAt,
      };
    }

    try {
      const settingsKeyColumn = await getSettingsKeyColumn(activePool);

      if (!settingsKeyColumn) {
        return {
          complete: false,
          dbConfigured: true,
          dbReachable: true,
          reason: "settings_table_missing",
          message: "Settings table has not been created yet.",
          checkedAt,
        };
      }

      const [rows] = await activePool.execute(
        `SELECT value FROM settings WHERE \`${settingsKeyColumn}\` = ? LIMIT 1`,
        ["installation_complete"],
      );
      const [row] = Array.isArray(rows) ? (rows as Array<{ value?: string | number | null }>) : [];
      const complete = String(row?.value || "") === "1";

      return {
        complete,
        dbConfigured: true,
        dbReachable: true,
        reason: complete ? "complete" : "not_installed",
        message: complete
          ? "Installation has already been completed."
          : "Installation is pending.",
        checkedAt,
      };
    } catch (error) {
      const code = getErrorCode(error);

      return {
        complete: false,
        dbConfigured: true,
        dbReachable: true,
        reason: code === "ER_NO_SUCH_TABLE" ? "settings_table_missing" : "status_unreadable",
        message:
          code === "ER_NO_SUCH_TABLE"
            ? "Settings table has not been created yet."
            : getErrorMessage(error),
        checkedAt,
      };
    }
  } finally {
    await activePool.end();
  }
}
