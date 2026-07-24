import fs from "fs/promises";
import path from "path";
import bcrypt from "bcryptjs";
import type { ExecuteValues } from "mysql2";
import type { Pool, PoolConnection } from "mysql2/promise";
import pool, { createDatabasePool } from "@/lib/db";
import type { DatabaseConfigInput } from "@/lib/install/databaseConfig";

export type InstallAdminInput = {
  name: string;
  email: string;
  phone?: string;
  password: string;
  database?: DatabaseConfigInput;
};

export type InstallationResult = {
  createdTables: string[];
  seededTables: string[];
  alteredTables: string[];
  adminEmail: string;
};

const seedTables = new Set([
  "settings",
  "cms_pages",
]);

function normalizeDumpSql(sql: string) {
  return sql
    .replace(/\r\n/g, "\n")
    .replace(/COLLATE=utf8mb4_0900_ai_ci/g, "COLLATE=utf8mb4_unicode_ci")
    .replace(/COLLATE utf8mb4_0900_ai_ci/g, "COLLATE utf8mb4_unicode_ci")
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();

      return (
        trimmed &&
        !trimmed.startsWith("--") &&
        !trimmed.startsWith("/*!") &&
        !trimmed.startsWith("LOCK TABLES") &&
        !trimmed.startsWith("UNLOCK TABLES")
      );
    })
    .join("\n");
}

function splitSqlStatements(sql: string) {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (const char of sql) {
    current += char;

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (char === ";" && !inSingleQuote && !inDoubleQuote) {
      statements.push(current.slice(0, -1).trim());
      current = "";
    }
  }

  if (current.trim()) {
    statements.push(current.trim());
  }

  return statements.filter(Boolean);
}

function getTableName(statement: string, pattern: RegExp) {
  return statement.match(pattern)?.[1] || "";
}

function shouldExecuteStatement(statement: string) {
  const upper = statement.trim().toUpperCase();

  if (
    upper.startsWith("SET ") ||
    upper.startsWith("START TRANSACTION") ||
    upper.startsWith("COMMIT") ||
    upper.startsWith("CREATE DATABASE") ||
    upper.startsWith("USE ")
  ) {
    return false;
  }

  if (/^CREATE TABLE `([^`]+)`/i.test(statement)) {
    return true;
  }

  if (/^ALTER TABLE `([^`]+)`/i.test(statement)) {
    return true;
  }

  const insertTable = getTableName(statement, /^INSERT INTO `([^`]+)`/i);

  return Boolean(insertTable && seedTables.has(insertTable));
}

async function loadMigrationStatements() {
  const configuredPath = process.env.INSTALLER_SQL_PATH?.trim();
  const dumpPath = configuredPath
    ? path.resolve(configuredPath)
    : path.join(process.cwd(), "installer.sql");
  let dump = "";

  try {
    dump = await fs.readFile(dumpPath, "utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      String((error as { code?: string }).code) === "ENOENT"
    ) {
      throw new Error(
        `Installer schema file was not found at ${dumpPath}. Keep installer.sql in the app root or set INSTALLER_SQL_PATH.`,
      );
    }

    throw error;
  }

  return splitSqlStatements(normalizeDumpSql(dump)).filter(shouldExecuteStatement);
}

async function getTableCount(activePool: Pool) {
  const [rows] = await activePool.execute(
    `SELECT COUNT(*) AS tableCount
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE()`,
  );
  const [row] = Array.isArray(rows) ? (rows as Array<{ tableCount?: number | string }>) : [];

  return Number(row?.tableCount || 0);
}

function assertFreshDatabase(tableCount: number) {
  if (tableCount !== 0) {
    throw new Error(
      `This database already has ${tableCount} table${tableCount === 1 ? "" : "s"}. Use an empty database for installation.`,
    );
  }
}

function quoteIdentifier(value: string) {
  return `\`${value.replace(/`/g, "``")}\``;
}

function adminUsername(email: string) {
  return email
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "admin";
}

async function getTableColumns(connection: PoolConnection, tableName: string) {
  const [rows] = await connection.execute(
    `SELECT COLUMN_NAME AS columnName
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [tableName],
  );

  return new Set(
    (Array.isArray(rows) ? (rows as Array<{ columnName?: string }>) : [])
      .map((row) => String(row.columnName || ""))
      .filter(Boolean),
  );
}

async function insertAdminUser(
  connection: PoolConnection,
  admin: ReturnType<typeof validateAdmin>,
  passwordHash: string,
) {
  const columns = await getTableColumns(connection, "users");

  if (!columns.size) {
    throw new Error("Users table was not created by installer.sql.");
  }

  const values = new Map<string, ExecuteValues>();
  const username = adminUsername(admin.email);

  if (columns.has("name")) values.set("name", admin.name);
  if (columns.has("username")) values.set("username", username);
  if (columns.has("email")) values.set("email", admin.email);
  if (columns.has("phone")) values.set("phone", admin.phone);
  if (columns.has("address")) values.set("address", "");
  if (columns.has("password")) values.set("password", passwordHash);
  if (columns.has("role")) values.set("role", "admin");
  if (columns.has("group")) values.set("group", "admin");
  if (columns.has("status")) values.set("status", "active");
  if (columns.has("email_verified_at")) values.set("email_verified_at", new Date());
  if (columns.has("created_at")) values.set("created_at", new Date());
  if (columns.has("updated_at")) values.set("updated_at", new Date());

  for (const required of ["email", "password"]) {
    if (!values.has(required)) {
      throw new Error(`Users table is missing required installer column: ${required}.`);
    }
  }

  const insertColumns = Array.from(values.keys());
  const placeholders = insertColumns.map(() => "?").join(", ");

  await connection.execute(
    `INSERT INTO users (${insertColumns.map(quoteIdentifier).join(", ")})
     VALUES (${placeholders})`,
    insertColumns.map((column) => values.get(column)),
  );
}

async function markInstallationComplete(connection: PoolConnection) {
  const settingsColumns = await getTableColumns(connection, "settings");
  const keyColumn = settingsColumns.has("field_name")
    ? "field_name"
    : settingsColumns.has("name")
      ? "name"
      : "";

  if (!keyColumn || !settingsColumns.has("value")) {
    throw new Error("Settings table must include field_name/value or name/value columns.");
  }

  const insertColumns = [keyColumn, "value"];
  const values: ExecuteValues[] = ["installation_complete", "1"];

  if (settingsColumns.has("created_at")) {
    insertColumns.push("created_at");
    values.push(new Date());
  }

  if (settingsColumns.has("updated_at")) {
    insertColumns.push("updated_at");
    values.push(new Date());
  }

  await connection.execute(
    `INSERT INTO settings (${insertColumns.map(quoteIdentifier).join(", ")})
     VALUES (${insertColumns.map(() => "?").join(", ")})
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    values,
  );
}

function validateAdmin(input: InstallAdminInput) {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const phone = (input.phone || "").trim();
  const password = input.password;

  if (!name) {
    throw new Error("Admin name is required.");
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid admin email address.");
  }

  if (password.length < 8) {
    throw new Error("Admin password must be at least 8 characters.");
  }

  return {
    name,
    email,
    phone,
    password,
  };
}

export async function runFreshInstallation(input: InstallAdminInput): Promise<InstallationResult> {
  const admin = validateAdmin(input);
  const activePool = input.database === undefined ? pool : createDatabasePool(input.database);
  const shouldClose = input.database !== undefined;
  const createdTables = new Set<string>();
  const seededTables = new Set<string>();
  const alteredTables = new Set<string>();
  let connection: PoolConnection | null = null;

  try {
    const tableCount = await getTableCount(activePool);
    assertFreshDatabase(tableCount);

    const statements = await loadMigrationStatements();
    connection = await activePool.getConnection();

    await connection.query("SET FOREIGN_KEY_CHECKS = 0");

    for (const statement of statements) {
      await connection.query(statement);

      const createdTable = getTableName(statement, /^CREATE TABLE `([^`]+)`/i);
      const insertedTable = getTableName(statement, /^INSERT INTO `([^`]+)`/i);
      const alteredTable = getTableName(statement, /^ALTER TABLE `([^`]+)`/i);

      if (createdTable) {
        createdTables.add(createdTable);
      }

      if (insertedTable) {
        seededTables.add(insertedTable);
      }

      if (alteredTable) {
        alteredTables.add(alteredTable);
      }
    }

    await connection.query("SET FOREIGN_KEY_CHECKS = 1");

    const passwordHash = await bcrypt.hash(admin.password, 12);

    await insertAdminUser(connection, admin, passwordHash);
    await markInstallationComplete(connection);

    return {
      createdTables: Array.from(createdTables).sort(),
      seededTables: Array.from(seededTables).sort(),
      alteredTables: Array.from(alteredTables).sort(),
      adminEmail: admin.email,
    };
  } catch (error) {
    if (connection) {
      try {
        await connection.query("SET FOREIGN_KEY_CHECKS = 1");
      } catch {
        // The original install error is more useful to report.
      }
    }

    throw error;
  } finally {
    connection?.release();
    if (shouldClose) {
      await activePool.end();
    }
  }
}
