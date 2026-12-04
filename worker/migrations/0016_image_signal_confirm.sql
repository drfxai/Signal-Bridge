-- Telegram image signals: when the caption and the chart image disagree, or a
-- chart-only reading fails its plausibility check, ask the member to Confirm or
-- Reject instead of dropping the signal. 1 = ask (default), 0 = reject as before.
ALTER TABLE member_signal_settings ADD COLUMN image_mismatch_confirm INTEGER NOT NULL DEFAULT 1 CHECK(image_mismatch_confirm IN (0,1));

-- One pending decision per member and source message. expires_at is epoch ms.
CREATE TABLE IF NOT EXISTS telegram_signal_confirmations (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 source_ref TEXT NOT NULL,
 reason TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('caption','image')),
 signal_json TEXT NOT NULL,
 detail_json TEXT,
 owner_telegram_id TEXT NOT NULL,
 warn_chat_id TEXT NOT NULL,
 message_id TEXT,
 lang TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','expired')),
 command_id TEXT,
 expires_at INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 resolved_at TEXT,
 resolved_by TEXT,
 UNIQUE(user_id,source_ref)
);
CREATE INDEX IF NOT EXISTS idx_signal_confirmations_user_status ON telegram_signal_confirmations(user_id,status,expires_at);
