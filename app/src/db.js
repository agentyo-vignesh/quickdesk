// Database access.
// On AWS: reads the RDS master credentials from Secrets Manager (DB_SECRET_ARN)
// and connects over TLS using the RDS CA bundle.
// Locally: set DB_USER / DB_PASSWORD and DB_SSL=false instead of DB_SECRET_ARN.
import fs from "node:fs";
import pg from "pg";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

let pool = null;

async function getCredentials() {
  if (!process.env.DB_SECRET_ARN) {
    return { username: process.env.DB_USER, password: process.env.DB_PASSWORD };
  }
  const sm = new SecretsManagerClient({ region: process.env.AWS_REGION });
  const out = await sm.send(new GetSecretValueCommand({ SecretId: process.env.DB_SECRET_ARN }));
  const secret = JSON.parse(out.SecretString);
  return { username: secret.username, password: secret.password };
}

function sslConfig() {
  if (process.env.DB_SSL === "false") return false;
  const caPath = process.env.DB_CA_PATH || "/opt/quickdesk/rds-ca.pem";
  return { ca: fs.readFileSync(caPath, "utf8"), rejectUnauthorized: true };
}

async function getPool() {
  if (pool) return pool;
  const { username, password } = await getCredentials();
  pool = new pg.Pool({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || "quickdesk",
    user: username,
    password,
    ssl: sslConfig(),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  pool.on("error", (err) => console.error(JSON.stringify({ msg: "pg pool error", error: err.message })));
  return pool;
}

async function resetPool() {
  const old = pool;
  pool = null;
  if (old) await old.end().catch(() => {});
}

// Run a query. If the password was rotated in Secrets Manager (error 28P01),
// drop the pool, fetch the new secret and retry once.
export async function query(text, params = []) {
  try {
    return await (await getPool()).query(text, params);
  } catch (err) {
    if (err.code === "28P01" && process.env.DB_SECRET_ARN) {
      console.warn(JSON.stringify({ msg: "DB auth failed, reloading secret and retrying" }));
      await resetPool();
      return (await getPool()).query(text, params);
    }
    throw err;
  }
}

export async function initSchema() {
  const sql = fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
  await query(sql);
}

export async function closeDb() {
  await resetPool();
}
