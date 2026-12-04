-- Per-member freshness window (seconds) for Telegram -> MT5 signals.
-- NULL means the platform default (600 s). Application code clamps to 60..1800.
ALTER TABLE member_signal_settings ADD COLUMN signal_max_age_seconds INTEGER CHECK(signal_max_age_seconds IS NULL OR signal_max_age_seconds BETWEEN 60 AND 1800);
