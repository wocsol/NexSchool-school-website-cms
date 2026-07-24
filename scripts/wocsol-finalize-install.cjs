#!/usr/bin/env node

const fs = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");

const jobPath = process.argv[2];
const delayMs = Number(process.env.WOCSOL_DEFERRED_FINALIZATION_DELAY_MS || 1500);

const restartSensitiveRootFiles = new Set([
  "next.config.cjs",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
]);

const installerOnlyTargets = [
  "next.config.ts",
  "middleware.ts",
  path.join("src", "middleware.ts"),
  path.join("src", "pages", "index.tsx"),
  path.join("src", "pages", "activate.tsx"),
  path.join("src", "pages", "activate.module.css"),
  path.join("src", "pages", "install.tsx"),
  path.join("src", "pages", "install.module.css"),
  path.join("src", "pages", "installation-complete.tsx"),
  path.join("src", "pages", "installation-complete.module.css"),
  path.join("src", "pages", "api", "install"),
  path.join("src", "pages", "api", "license"),
  path.join("src", "lib", "install"),
  path.join("src", "lib", "wocsol", "premiumPayload.ts"),
];

const skippedPayloadEntries = new Set([".env", ".env.local", ".wocsol", "node_modules", ".next"]);
const routeFilesThatMustSurvive = [
  "src/pages/_app.tsx",
  "src/pages/_app.ts",
  "src/pages/_app.jsx",
  "src/pages/_app.js",
  "src/pages/index.tsx",
  "src/pages/index.ts",
  "src/pages/index.jsx",
  "src/pages/index.js",
  "pages/index.tsx",
  "pages/index.ts",
  "pages/index.jsx",
  "pages/index.js",
  "src/app/page.tsx",
  "src/app/page.ts",
  "src/app/page.jsx",
  "src/app/page.js",
  "app/page.tsx",
  "app/page.ts",
  "app/page.jsx",
  "app/page.js",
];
const routeGuardFiles = [
  "middleware.ts",
  "middleware.js",
  "proxy.ts",
  "proxy.js",
  path.join("src", "middleware.ts"),
  path.join("src", "middleware.js"),
  path.join("src", "proxy.ts"),
  path.join("src", "proxy.js"),
];
const sourceFileExtensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runProcess(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: process.env,
    });
    const output = [];

    child.stdout?.on("data", (chunk) => output.push(String(chunk)));
    child.stderr?.on("data", (chunk) => output.push(String(chunk)));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`${command} ${args.join(" ")} exited with ${code}: ${output.join("").slice(-4000)}`));
    });
  });
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function nodeModulePath(root, packageName) {
  const parts = String(packageName || "").split("/").filter(Boolean);
  return path.join(root, "node_modules", ...parts);
}

async function pathExistsWithAnyExtension(root, baseRelativePath) {
  for (const extension of sourceFileExtensions) {
    if (await exists(path.join(root, `${baseRelativePath}${extension}`))) {
      return true;
    }
  }

  return false;
}

async function assertDirectDependenciesInstalled(root) {
  const packageJsonPath = path.join(root, "package.json");
  if (!(await exists(packageJsonPath))) return;

  const packageJson = await readJson(packageJsonPath);
  const dependencyNames = [
    ...Object.keys(packageJson.dependencies || {}),
    ...Object.keys(packageJson.devDependencies || {}),
  ];
  const missing = [];

  for (const dependencyName of dependencyNames) {
    if (!(await exists(nodeModulePath(root, dependencyName)))) {
      missing.push(dependencyName);
    }
  }

  if (missing.length) {
    throw new Error(
      `Final app dependency install is incomplete. Missing node_modules entries: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? "..." : ""}`,
    );
  }
}

async function assertPayloadRoutesSurvived(root, stagingRoot) {
  const missing = [];

  for (const relativePath of routeFilesThatMustSurvive) {
    if ((await exists(path.join(stagingRoot, relativePath))) && !(await exists(path.join(root, relativePath)))) {
      missing.push(relativePath);
    }
  }

  if (missing.length) {
    throw new Error(`Final app is missing payload route file(s): ${missing.join(", ")}`);
  }
}

async function assertRouteGuardImportsResolve(root) {
  const missing = [];
  let needsRuntimeVerifyRoute = false;

  for (const relativePath of routeGuardFiles) {
    const filePath = path.join(root, relativePath);
    if (!(await exists(filePath))) continue;

    const source = await fs.readFile(filePath, "utf8");

    if (
      source.includes("@/lib/license/session") &&
      !(await pathExistsWithAnyExtension(root, path.join("src", "lib", "license", "session")))
    ) {
      missing.push("src/lib/license/session");
    }

    if (
      source.includes("@/lib/wocsol/runtimeLicense") &&
      !(await pathExistsWithAnyExtension(root, path.join("src", "lib", "wocsol", "runtimeLicense")))
    ) {
      missing.push("src/lib/wocsol/runtimeLicense");
    }

    if (source.includes("verifyWocsolRuntimeLicense") || source.includes("@/lib/wocsol/runtimeLicense")) {
      needsRuntimeVerifyRoute = true;
    }
  }

  if (needsRuntimeVerifyRoute) {
    const hasVerifyRoute =
      (await pathExistsWithAnyExtension(root, path.join("src", "pages", "api", "wocsol", "verify"))) ||
      (await pathExistsWithAnyExtension(root, path.join("pages", "api", "wocsol", "verify"))) ||
      (await pathExistsWithAnyExtension(root, path.join("src", "app", "api", "wocsol", "verify", "route"))) ||
      (await pathExistsWithAnyExtension(root, path.join("app", "api", "wocsol", "verify", "route")));

    if (!hasVerifyRoute) {
      missing.push("api/wocsol/verify route");
    }
  }

  if (missing.length) {
    throw new Error(`Final app runtime guard import validation failed. Missing: ${Array.from(new Set(missing)).join(", ")}`);
  }
}

async function assertFinalApplicationReady(root, stagingRoot) {
  await assertPayloadRoutesSurvived(root, stagingRoot);
  await assertDirectDependenciesInstalled(root);
  await assertRouteGuardImportsResolve(root);
}

async function installPayloadDependencies(root) {
  if (!(await exists(path.join(root, "package.json")))) return;

  try {
    await runProcess("npm", ["install"], root);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";

    if (!/ERESOLVE|legacy-peer-deps|could not resolve/i.test(message)) {
      throw error;
    }

    await runProcess("npm", ["install", "--legacy-peer-deps"], root);
  }
}

function parseEnvFile(source) {
  const values = {};

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1);

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

async function readDatabaseConfig(root) {
  const envPath = path.join(root, ".env.local");
  const fileEnv = (await exists(envPath))
    ? parseEnvFile(await fs.readFile(envPath, "utf8"))
    : {};
  const merged = { ...process.env, ...fileEnv };

  return {
    host: String(merged.DB_HOST || "").trim(),
    port: Number(String(merged.DB_PORT || "3306").trim() || 3306),
    user: String(merged.DB_USER || "").trim(),
    password: String(merged.DB_PASSWORD || ""),
    database: String(merged.DB_NAME || "").trim(),
  };
}

function normalizeDumpSql(sql) {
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

function splitSqlStatements(sql) {
  const statements = [];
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

  if (current.trim()) statements.push(current.trim());
  return statements.filter(Boolean);
}

function parseCreateTableColumns(sql) {
  const tables = [];
  const pattern = /CREATE TABLE `([^`]+)` \(([\s\S]*?)\) ENGINE=/gi;
  let match;

  while ((match = pattern.exec(sql))) {
    const table = match[1];
    const body = match[2];
    const columns = [];

    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/,$/, "");
      const column = line.match(/^`([^`]+)`\s+([\s\S]+)$/);

      if (column) {
        columns.push({ name: column[1], definition: column[2] });
      }
    }

    tables.push({ table, columns });
  }

  return tables;
}

function quoteIdentifier(value) {
  return `\`${String(value).replace(/`/g, "``")}\``;
}

function isBenignDatabaseReplayError(error) {
  const code = String(error?.code || "");
  const errno = Number(error?.errno || 0);
  const message = String(error?.sqlMessage || error?.message || "");

  return (
    code === "ER_TABLE_EXISTS_ERROR" ||
    code === "ER_DUP_FIELDNAME" ||
    code === "ER_DUP_KEYNAME" ||
    code === "ER_DUP_ENTRY" ||
    code === "ER_MULTIPLE_PRI_KEY" ||
    errno === 1050 ||
    errno === 1060 ||
    errno === 1061 ||
    errno === 1062 ||
    errno === 1068 ||
    (errno === 1005 && /Duplicate key/i.test(message))
  );
}

function statementForReplay(statement) {
  return statement.replace(/^INSERT\s+INTO\s+/i, "INSERT IGNORE INTO ");
}

async function tableExists(connection, tableName) {
  const [rows] = await connection.execute(
    `SELECT 1
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
     LIMIT 1`,
    [tableName],
  );

  return Array.isArray(rows) && rows.length > 0;
}

async function getTableColumns(connection, tableName) {
  const [rows] = await connection.execute(
    `SELECT COLUMN_NAME AS columnName
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?`,
    [tableName],
  );

  return new Set(
    (Array.isArray(rows) ? rows : [])
      .map((row) => String(row.columnName || ""))
      .filter(Boolean),
  );
}

async function reconcileMissingColumns(connection, createTables) {
  for (const { table, columns } of createTables) {
    if (!(await tableExists(connection, table))) continue;

    const existingColumns = await getTableColumns(connection, table);

    for (const column of columns) {
      if (existingColumns.has(column.name)) continue;

      try {
        await connection.query(
          `ALTER TABLE ${quoteIdentifier(table)} ADD COLUMN ${quoteIdentifier(column.name)} ${column.definition}`,
        );
        existingColumns.add(column.name);
      } catch (error) {
        if (!isBenignDatabaseReplayError(error)) {
          throw error;
        }
      }
    }
  }
}

async function assertFinalDatabaseSchema(connection, createTables) {
  const missing = [];

  for (const { table, columns } of createTables) {
    if (!(await tableExists(connection, table))) {
      missing.push(table);
      continue;
    }

    const existingColumns = await getTableColumns(connection, table);

    for (const column of columns) {
      if (!existingColumns.has(column.name)) {
        missing.push(`${table}.${column.name}`);
      }
    }
  }

  if (missing.length) {
    throw new Error(
      `Final database schema is incomplete. Missing: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? "..." : ""}`,
    );
  }
}

async function applyFinalDatabaseSql(root) {
  const sqlPath = path.join(root, "database.sql");
  if (!(await exists(sqlPath))) return;

  const config = await readDatabaseConfig(root);
  if (!config.host || !config.user || !config.database) {
    throw new Error("Final database import requires DB_HOST, DB_USER, and DB_NAME in .env.local.");
  }

  const mysql = require("mysql2/promise");
  const normalizedSql = normalizeDumpSql(await fs.readFile(sqlPath, "utf8"));
  const createTables = parseCreateTableColumns(normalizedSql);
  const statements = splitSqlStatements(normalizedSql).filter((statement) => {
    const upper = statement.trim().toUpperCase();
    return !(
      upper.startsWith("SET ") ||
      upper.startsWith("START TRANSACTION") ||
      upper.startsWith("COMMIT") ||
      upper.startsWith("CREATE DATABASE") ||
      upper.startsWith("USE ")
    );
  });
  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    multipleStatements: false,
  });

  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    await reconcileMissingColumns(connection, createTables);

    for (const statement of statements) {
      try {
        await connection.query(statementForReplay(statement));
      } catch (error) {
        if (!isBenignDatabaseReplayError(error)) {
          throw error;
        }
      }
    }

    await reconcileMissingColumns(connection, createTables);
    await assertFinalDatabaseSchema(connection, createTables);
  } finally {
    try {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    } catch {}
    await connection.end();
  }
}

async function copyDirContents(source, destination) {
  await fs.mkdir(destination, { recursive: true });

  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (skippedPayloadEntries.has(entry.name)) continue;

    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);

    if (entry.isDirectory()) {
      await copyDirContents(sourcePath, destinationPath);
      continue;
    }

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.copyFile(sourcePath, destinationPath);
  }
}

async function copyPayloadFileIfPresent(sourceRoot, destinationRoot, relativePath) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const destinationPath = path.join(destinationRoot, relativePath);

  try {
    const sourceStats = await fs.stat(sourcePath);

    if (sourceStats.isDirectory()) {
      await fs.rm(destinationPath, { recursive: true, force: true });
      await copyDirContents(sourcePath, destinationPath);
      return;
    }

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.copyFile(sourcePath, destinationPath);
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw error;
    }
  }
}

async function copyRestartSensitiveRootFiles(sourceRoot, destinationRoot) {
  for (const fileName of restartSensitiveRootFiles) {
    await copyPayloadFileIfPresent(sourceRoot, destinationRoot, fileName);
  }
}

async function removeInstallerOnlyFiles(root, stagingRoot) {
  for (const target of installerOnlyTargets) {
    if (stagingRoot && (await exists(path.join(stagingRoot, target)))) {
      continue;
    }

    await fs.rm(path.join(root, target), { recursive: true, force: true });
  }
}

async function removeMiddlewareWhenProxyExists(root) {
  const routeGuards = [
    {
      proxy: path.join(root, "proxy.ts"),
      middleware: path.join(root, "middleware.ts"),
    },
    {
      proxy: path.join(root, "src", "proxy.ts"),
      middleware: path.join(root, "src", "middleware.ts"),
    },
  ];

  for (const guard of routeGuards) {
    if (await exists(guard.proxy)) {
      await fs.rm(guard.middleware, { recursive: true, force: true });
    }
  }
}

async function removePagesRoutesWhenAppRoutesExist(root) {
  const routeGuards = [
    {
      appRoute: path.join(root, "src", "app", "install", "page.tsx"),
      pagesRoutes: [
        path.join(root, "src", "pages", "install.tsx"),
        path.join(root, "src", "pages", "install.module.css"),
      ],
    },
    {
      appRoute: path.join(root, "src", "app", "installation-complete", "page.tsx"),
      pagesRoutes: [
        path.join(root, "src", "pages", "installation-complete.tsx"),
        path.join(root, "src", "pages", "installation-complete.module.css"),
      ],
    },
  ];

  for (const guard of routeGuards) {
    if (!(await exists(guard.appRoute))) continue;

    await Promise.all(
      guard.pagesRoutes.map((routePath) =>
        fs.rm(routePath, { recursive: true, force: true }),
      ),
    );
  }
}

async function reconcileFinalApplicationRoutes(root) {
  await removeMiddlewareWhenProxyExists(root);
  await removePagesRoutesWhenAppRoutesExist(root);
}

async function writeStatus(runtimeRoot, status, details = {}) {
  await fs.mkdir(runtimeRoot, { recursive: true });
  await fs.writeFile(
    path.join(runtimeRoot, "deferred-finalization-status.json"),
    JSON.stringify({ status, updatedAt: new Date().toISOString(), ...details }, null, 2),
    "utf8",
  );
}

async function signalRestart(runtimeRoot, reason) {
  await fs.mkdir(runtimeRoot, { recursive: true });
  await fs.writeFile(
    path.join(runtimeRoot, "dev-restart.json"),
    JSON.stringify({ reason, requestedAt: new Date().toISOString(), nonce: Math.random() }, null, 2),
    "utf8",
  );
}

async function main() {
  if (!jobPath) {
    throw new Error("Missing deferred finalization job path.");
  }

  const job = JSON.parse(await fs.readFile(jobPath, "utf8"));
  const root = String(job.installationRoot || "").trim();
  const stagingRoot = String(job.payloadStagingPath || "").trim();
  const runtimeRoot = path.join(root, ".wocsol", "runtime");

  if (!root || !stagingRoot) {
    throw new Error("Deferred finalization job is incomplete.");
  }

  await writeStatus(runtimeRoot, "pending", { step: "waiting" });
  await sleep(delayMs);
  await writeStatus(runtimeRoot, "pending", { step: "stopping_dev_server" });
  await signalRestart(runtimeRoot, "premium_payload_route_swap");
  await sleep(Number(process.env.WOCSOL_ROUTE_SWAP_DELAY_MS || 1800));
  await writeStatus(runtimeRoot, "pending", { step: "copying_payload_files" });
  await copyDirContents(stagingRoot, root);
  await writeStatus(runtimeRoot, "pending", { step: "applying_final_database_schema" });
  await applyFinalDatabaseSql(root);
  await writeStatus(runtimeRoot, "pending", { step: "installing_dependencies" });
  await installPayloadDependencies(root);
  await writeStatus(runtimeRoot, "pending", { step: "cleaning_installer_files" });
  await removeInstallerOnlyFiles(root, stagingRoot);
  await copyRestartSensitiveRootFiles(stagingRoot, root);
  await reconcileFinalApplicationRoutes(root);
  await writeStatus(runtimeRoot, "pending", { step: "verifying_final_app" });
  await assertFinalApplicationReady(root, stagingRoot);
  await writeStatus(runtimeRoot, "complete", { step: "restart_requested" });
  await signalRestart(runtimeRoot, "premium_payload_finalized");
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);

  try {
    if (jobPath) {
      const job = JSON.parse(await fs.readFile(jobPath, "utf8"));
      const root = String(job.installationRoot || "").trim();
      if (root) {
        await writeStatus(path.join(root, ".wocsol", "runtime"), "failed", { error: message });
      }
    }
  } catch {}

  console.error("Deferred premium payload finalization failed:", error);
  process.exit(1);
});
