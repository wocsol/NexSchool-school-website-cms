import mysql from "mysql2/promise";
import {
  normalizeDatabaseConfig,
  type DatabaseConfigInput,
} from "@/lib/install/databaseConfig";

declare global {
  // prevents multiple pools in dev hot-reload
  // eslint-disable-next-line no-var
  var mysqlPool: mysql.Pool | undefined;
}

export function createDatabasePool(input?: DatabaseConfigInput) {
  const config = normalizeDatabaseConfig(input);

  return mysql.createPool({
    host: config.host,
    port: Number(config.port || 3306),
    user: config.user,
    password: config.password,
    database: config.database,

    waitForConnections: true,

    // Prevents connection spikes during installer checks.
    connectionLimit: 5,

    queueLimit: 0,
  });
}

const pool =
  global.mysqlPool ??
  createDatabasePool();

// store globally (prevents duplicate pools in dev mode)
global.mysqlPool = pool;

export async function query(sql: string, params?: any[]): Promise<any> {
  try {
    const [rows] = await pool.execute(sql, params);
    return rows;
  } catch (err) {
    console.error("DB QUERY ERROR:", err);
    throw err;
  }
}

export default pool as any;
