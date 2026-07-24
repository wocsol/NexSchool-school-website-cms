export type DatabaseConfig = {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
};

export type DatabaseConfigInput =
  | Partial<DatabaseConfig>
  | Record<string, unknown>
  | null
  | undefined;

function readObject(input: DatabaseConfigInput) {
  if (!input || typeof input !== "object") return {};
  return input as Record<string, unknown>;
}

function readString(value: unknown, trim = true) {
  if (typeof value !== "string") return "";
  return trim ? value.trim() : value;
}

function firstString(object: Record<string, unknown>, keys: string[], trim = true) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
    return readString(object[key], trim);
  }

  return "";
}

export function normalizeDatabaseConfig(input?: DatabaseConfigInput): DatabaseConfig {
  const object = readObject(input);
  const useEnv = input === undefined;

  return {
    host: firstString(object, ["host", "DB_HOST"]) || (useEnv ? process.env.DB_HOST || "" : ""),
    port: firstString(object, ["port", "DB_PORT"]) || (useEnv ? process.env.DB_PORT || "3306" : "3306"),
    user: firstString(object, ["user", "username", "DB_USER"]) || (useEnv ? process.env.DB_USER || "" : ""),
    password: firstString(object, ["password", "DB_PASSWORD"], false) || (useEnv ? process.env.DB_PASSWORD || "" : ""),
    database: firstString(object, ["database", "name", "DB_NAME"]) || (useEnv ? process.env.DB_NAME || "" : ""),
  };
}

export function hasDatabaseConfig(config: DatabaseConfig) {
  return Boolean(config.host && config.user && config.database);
}

export function databaseUrlFromConfig(input?: DatabaseConfigInput) {
  if (input === undefined && process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }

  const config = normalizeDatabaseConfig(input);

  if (!hasDatabaseConfig(config)) return "";

  const credentials = config.password
    ? `${encodeURIComponent(config.user)}:${encodeURIComponent(config.password)}`
    : encodeURIComponent(config.user);

  return `mysql://${credentials}@${config.host}:${config.port || "3306"}/${encodeURIComponent(config.database)}`;
}

export function databaseEnvUpdates(input?: DatabaseConfigInput) {
  const config = normalizeDatabaseConfig(input);

  if (!hasDatabaseConfig(config)) return {};

  return {
    DB_HOST: config.host,
    DB_PORT: config.port || "3306",
    DB_USER: config.user,
    DB_PASSWORD: config.password,
    DB_NAME: config.database,
    DATABASE_URL: databaseUrlFromConfig(input),
  };
}
