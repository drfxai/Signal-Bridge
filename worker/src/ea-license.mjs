import { parseAgentToken, sha256Hex } from './agent-auth.mjs';

// Single source of truth for SignalBridge licence lengths. The site worker (new
// licences, admin grants), this hub and the copy/README tests all read these.
// The free trial is one month, counted from the first MT5 activation.
export const TRIAL_MONTHS = 1;
export const EA_LICENSE_PLANS = Object.freeze({
 trial: '+1 month',
 quarterly: '+3 months',
 annual: '+1 year',
});

// Key of the one-trial-per-MT5-account ledger (ea_trial_claims). Mirrors the SQL
// used to backfill it in worker/migrations/0017_ea_trial_claims.sql exactly:
// login = trim(' ') then drop leading zeros; server = trim(' ') then ASCII lower-case.
export function normalizeEaAccount(login, server) {
 const l = String(login ?? '').replace(/^ +| +$/g, '').replace(/^0+(?=.)/, '');
 const s = String(server ?? '').replace(/^ +| +$/g, '').replace(/[A-Z]/g, c => c.toLowerCase());
 return { login: l, server: s };
}

// The key is an opaque, uniformly random 256-bit credential, not a reversible
// serial derived from an email, MT5 account number or other personal data.
export async function authenticateEaLicense(request, env) {
 const code = parseAgentToken(request);
 if (!code || !env?.DB) return null;
 const hash = await sha256Hex(code);
 return env.DB.prepare(
  "SELECT l.id AS license_id, l.agent_id AS id, a.tenant_id, " +
  "l.account_login, l.account_server, l.plan, l.expires_at, l.token_sha256 AS license_token_sha256 " +
  "FROM ea_licenses l JOIN agent_connections a ON a.id=l.agent_id " +
  "WHERE l.token_sha256=? AND l.status='active' AND a.status='active' " +
  "AND (l.expires_at IS NULL OR l.expires_at>CURRENT_TIMESTAMP) LIMIT 1"
 ).bind(hash).first();
}
