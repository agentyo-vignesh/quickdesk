// Simple agent login: one shared agent key.
// The browser sends it in the "x-agent-key" header (never in the URL).
// On AWS: the key lives in Secrets Manager (AGENT_KEY_SECRET_ARN), as a plain-text secret.
// Locally: set AGENT_KEY instead.
// If no key is configured, the dashboard routes stay locked (fail closed).
import crypto from "node:crypto";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

let cachedKey = null;
let cachedAt = 0;
const CACHE_MS = 5 * 60_000; // re-read the secret every 5 minutes, so a new key works without a restart

async function getAgentKey() {
  if (!process.env.AGENT_KEY_SECRET_ARN) return process.env.AGENT_KEY || null;
  if (cachedKey && Date.now() - cachedAt < CACHE_MS) return cachedKey;
  const sm = new SecretsManagerClient({ region: process.env.AWS_REGION });
  const out = await sm.send(new GetSecretValueCommand({ SecretId: process.env.AGENT_KEY_SECRET_ARN }));
  cachedKey = out.SecretString.trim();
  cachedAt = Date.now();
  return cachedKey;
}

// Compare in constant time, so the key cannot be guessed from response timing.
function sameKey(a, b) {
  const x = crypto.createHash("sha256").update(a).digest();
  const y = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

export async function requireAgent(req, res, next) {
  try {
    const expected = await getAgentKey();
    const given = req.get("x-agent-key") || "";
    if (!expected || !given || !sameKey(given, expected)) {
      return res.status(401).json({ errors: ["agent key required"] });
    }
    next();
  } catch (err) {
    console.error(JSON.stringify({ msg: "could not load agent key", error: err.name }));
    res.status(503).json({ errors: ["login is unavailable, try again later"] });
  }
}
