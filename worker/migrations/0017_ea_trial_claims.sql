-- One SignalBridge free trial per MT5 account (login + server), ever (H3).
-- The first licence that binds to an account records it here. A trial licence may
-- only bind when its claim wins the account's row (or already holds it); paid
-- licences always bind and simply record the account if it is new.
-- Keys are normalized exactly like normalizeEaAccount() in worker/src/ea-license.mjs:
--   login  = trim(' ') then leading zeros dropped ('0' stays '0')
--   server = trim(' ') then ASCII lower-case
CREATE TABLE IF NOT EXISTS ea_trial_claims (
 account_login TEXT NOT NULL CHECK(length(account_login) BETWEEN 1 AND 64),
 account_server TEXT NOT NULL CHECK(length(account_server) BETWEEN 1 AND 120),
 license_id TEXT NOT NULL,
 plan TEXT NOT NULL,
 claimed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(account_login,account_server)
);
CREATE INDEX IF NOT EXISTS idx_ea_trial_claims_license ON ea_trial_claims(license_id);

-- Why the last bind attempt of a still-unbound licence was refused (shown in the portal).
ALTER TABLE ea_licenses ADD COLUMN bind_error TEXT CHECK(bind_error IS NULL OR bind_error IN ('TRIAL_ALREADY_USED'));

-- Backfill: every account already bound to any licence (trial or paid, active or not)
-- has used its trial. The earliest licence holds the row. No licence is changed,
-- shortened or revoked; already-bound licences keep working because re-binding the
-- same licence to the same account never consults this table.
INSERT INTO ea_trial_claims (account_login,account_server,license_id,plan,claimed_at)
SELECT
 CASE WHEN trim(account_login,' ')='' THEN ''
      WHEN ltrim(trim(account_login,' '),'0')='' THEN '0'
      ELSE ltrim(trim(account_login,' '),'0') END,
 lower(trim(account_server,' ')),
 id,plan,COALESCE(activated_at,created_at,CURRENT_TIMESTAMP)
FROM ea_licenses
WHERE account_login IS NOT NULL AND account_server IS NOT NULL
 AND trim(account_login,' ')<>'' AND trim(account_server,' ')<>''
ORDER BY COALESCE(activated_at,created_at),id
ON CONFLICT(account_login,account_server) DO NOTHING;
