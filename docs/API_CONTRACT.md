# SignalBridge — Integration Contract
Updated: 2026-12-04. This is an integration guide, not a promise that every historical design endpoint is deployed.

## Trust boundary
- TradingView alerts use a unique private webhook token; never put broker credentials in alert bodies.
- Telegram events are accepted only through an authenticated bot webhook with source authorization.
- Every MT5 execution connection must authenticate and present a verified, licensed terminal/account identity.
- All credentials are scoped, revocable and stored server-side. A successful HTTP response does not imply a broker fill.

## Current endpoints
- `POST /v1/ingress/tradingview/<private_token>` — configured TradingView alert ingress.
- `GET /v1/ea/ws` — direct EA TLS/WebSocket upgrade (`signalbridge-ea-v1`).
  A licence binds to the first MT5 login + server that says `HELLO`. A **trial** licence (1 month from that first activation, `EA_LICENSE_PLANS.trial` in `worker/src/ea-license.mjs`) binds only if that account has never had any SignalBridge licence bound (trial or paid; table `ea_trial_claims`, server name compared case-insensitively, login without leading zeros); otherwise the hub answers `ERR|TRIAL_ALREADY_USED` and closes, and `/api/me` and `/api/connection/check` report `license_error: "TRIAL_ALREADY_USED"` while the licence is unbound. Paid licences always bind. Reconnecting the same licence on its own account is unchanged.
- `GET /v1/dashboard/summary` and `GET /v1/dashboard/ws` — authenticated telemetry and read-only observer.
- `POST /api/telegram/webhook` on `drfx.company` — verified Telegram bot updates.
- `POST /api/payments/ipn` on `drfx.company` — payment notification with provider-side signature verification.
- `GET /api/me` and site portal routes — authenticated membership operations.

The authoritative public contracts are the current Worker routers in `worker/src/index.mjs` and `site/src/worker.mjs`. All route permissions, status codes, request shapes and idempotency rules must be confirmed against deployed code before integration.

## Example TradingView payload
```json
{
  "symbol": "XAUUSD",
  "side": "BUY",
  "lot": 0.01,
  "sl": 2490.0,
  "tp1": 2510.0,
  "tp2": 2520.0
}
```

### Entry zones (`order.entry_range`)
Canonical signals may carry an optional entry zone instead of a single `reference_price`:

```json
{"order":{"type":"MARKET","volume":{"mode":"FIXED_LOTS","value":0.01},
 "stop_loss":3654,"take_profits":[3635,3629,3609],
 "entry_range":{"min":3639,"max":3649}}}
```

Validation (`validateEntryRange` in `worker/src/validate.mjs`, mirrored by the Telegram parser):
- `min < max`, both positive, width at most 2% of `min` (`ENTRY_RANGE_TOO_WIDE` otherwise);
- `entry_range` and `reference_price` are mutually exclusive (`AMBIGUOUS_ENTRY`);
- geometry is checked against **both** edges — BUY: SL below `min` and every TP above `max`; SELL: SL above `max` and every TP below `min` (`INVALID_PRICE_GEOMETRY`).

MT5 behaviour (EA capability `entry-range-v1`; older EAs never receive zone commands — the hub answers `EA_UPDATE_REQUIRED`):
- live price (Ask for BUY, Bid for SELL) inside the zone → market order;
- BUY above / SELL below the zone → BUY/SELL LIMIT at the nearer edge, expiring after `InpLimitExpiryMinutes` (default 30; broker expiry when supported, otherwise a local cancel), only if SL/TP are still valid for the limit price; within `InpSlippagePoints` of the edge it fills at market;
- price beyond the zone toward the stop, too far from it (`InpMaxPriceDeviationPct`), or already past SL or any TP → rejected with a receipt (`ENTRY_ZONE_PASSED`, `ENTRY_ZONE_TOO_FAR`, …);
- a LIMIT that expires unfilled reports `EXPIRED`.

### Telegram signals
- **Who may trade from a group:** in a private chat the sender must be the chat's own Telegram account (`PRIVATE_SENDER_MISMATCH` otherwise). In a group or supergroup, a new signal, an image signal, a reply-management command and an edit are accepted for a member's route only when the message comes from that member's own Telegram account (`site_users.telegram_id`), or is sent anonymously as the group itself (an anonymous admin: `sender_chat.id` = the group). Channel posts (`chat.type = channel`, where only admins can post) are accepted as before. Messages from anyone else (other group members, non-owner admins posting under their own name, posts "as" another channel, including a linked channel's automatic forward) are ignored silently: no reply in the group, no review row, response `{ok:true, ignored:'GROUP_SENDER_NOT_AUTHORIZED'}`. The check is per route, so when several members route one group each only trades from their own messages (or anonymous/channel posts) and nobody can manage another member's trade by replying. Telegram chat admins are not looked up (`getChatMember`); an admin who is not the route owner trades only by posting anonymously.
- **Freshness:** a message is accepted while both `message.date` and, for forwards, `forward_origin.date` are inside the member's window (`member_signal_settings.signal_max_age_seconds`; default 600 s, clamped to 60–1800 s; settable through `/api/member/settings`). A provider timestamp line such as `04 Dec 2026, 12:56 Dubai` is only an extra staleness check (fixed-offset zones only) and is never read as a price. Older signals → `STALE_SIGNAL` review. The EA re-validates live price at execution.
- **Images:** a photo or image document with a parseable caption uses the caption. Without one, the image (≤ 4 MB) is transcribed by the Workers AI binding `AI` (model `TELEGRAM_OCR_MODEL`, default `@cf/meta/llama-4-scout-17b-16e-instruct`) and the transcription goes through the same parser and validators; image-only signals must carry an explicit entry. No binding, unreadable text, oversize, or no entry → `IMAGE_UNREADABLE`. **A chart-only reading is never executed automatically:** it always goes to the Confirm / Reject warning below (with the transcribed side, symbol, entry, SL and TPs, and the values from the chart used on Confirm), whatever `image_mismatch_confirm` or `TELEGRAM_IMAGE_CROSSCHECK` say; when no warning can be placed (owner has no linked Telegram account, no bot token, or Telegram refuses the private message, e.g. the owner never started the bot) it is rejected as `IMAGE_SIGNAL_REQUIRES_CONFIRM`. The model's raw transcription is stored as `ocr_text` in `telegram_signal_confirmations.detail_json` for audit. When both caption and image parse but disagree on side, symbol, entry, SL or TPs → `IMAGE_CAPTION_MISMATCH`. Set `TELEGRAM_IMAGE_CROSSCHECK=off` to skip the cross-check (and the chart-only checks below). The smallest Telegram photo size whose long side is ≥ 1280 px is read (the largest one when none is that big). One deadline covers getFile, download and vision: 12 s for a chart-only reading, `TELEGRAM_CROSSCHECK_TIMEOUT_MS` (default 6000, 2000–12000) for the cross-check of a complete caption; when the cross-check does not finish in time, the caption is used exactly as when vision is unavailable (the image values are never used without a reading).
- **Latency:** the signal is dispatched to the EA hub before any Telegram reply; replies and review-queue rows run after dispatch (`ctx.waitUntil`). Authorization, agent-matched route mode and exit policy come from one D1 query; the command INSERT is the duplicate check (`idx_commands_telegram_source_unique`). Members of one channel are dispatched in parallel. See `docs/LATENCY.md`.
- **Mismatch → confirm:** `member_signal_settings.image_mismatch_confirm` (default `1`; `image_mismatch_confirm` boolean in `/api/member/settings`). When on, a complete caption that the image contradicts is not executed and not dropped: the member's private bot chat gets a warning listing each differing field (caption vs image) with **✅ Confirm & open** / **❌ Reject** buttons, and the caption values are used on Confirm. A chart-only reading that contradicts the caption's side or its stated R:R (`1:3RR`, `RR 1:3`, …) by more than 15 % is `IMAGE_LOW_CONFIDENCE` and its warning also lists those issues (when the option is off it is rejected as `IMAGE_LOW_CONFIDENCE`; a chart-only reading without such issues still asks to confirm). Decisions live in `telegram_signal_confirmations` (`pending` → `confirmed` / `rejected` / `expired`); only the owning Telegram account in the warning chat can answer, each decision is taken once, and Confirm after the confirm window (`TELEGRAM_SIGNAL_CONFIRM_SECONDS`, default 300 = 5 min, 60–1800) answers expired. A confirmed signal is dispatched under its original source message with a fresh 60 s validity; the EA still re-checks the live price. When off, the caption mismatch and `IMAGE_LOW_CONFIDENCE` cases are rejected as before.
- **Reply management** (reply to the signal message): `TP1/TP2/TP3 hit`, `SL hit`, `close` / `close all`, `move SL to BE` / `risk free` / `ریسک فری` → `BE`, `close half` / `close N%` → `CLOSE_PCT` (`management_value` = N), `SL to X` → `SL_MOVE` (`management_value` = X).
- **Edits:** an edited signal from the same chat whose original OPEN command exists and is open/pending becomes `MANAGE` / `MODIFY` with the new `order.stop_loss` and `order.take_profits`. Edits that change side or symbol, edits of unknown messages and edits of closed/rejected trades go to review.
- **Pips / points:** SL and TP may be written as a distance — see [`PIP_DISTANCE_SLTP.md`](PIP_DISTANCE_SLTP.md). The order then carries `stop_loss: null` / a `null` slot in `take_profits` plus `order.stop_loss_distance` / `order.take_profit_distances` (aligned with `take_profits`), and the EA (capability `pip-distance-v1`) places the price from the live fill. A bare SL/TP number far from the other prices is refused as `LEVEL_LOOKS_LIKE_PIPS`.
- `BE`, `CLOSE_PCT`, `SL_MOVE` and `MODIFY` require EA capability `manage-v2`. The EA never loosens a stop after break-even/risk-free, rejects targets/stops already crossed, and acts on an unfilled zone LIMIT by cancelling (close/SL) or modifying it.

### EA wire fields (appended, `CMD|…`)
Index 28/29: `entry_range.min/max` (0 when absent); 30: `management_value` (0 when absent). 31–34: SL, TP1, TP2, TP3 offset — a pip offset as its price distance (`3`), a point offset as broker points (`30pt`), `0` when the level is an absolute price. Index 14 (TP3) is 0 when the signal has fewer than three targets.

Prices are illustrative. Validate broker symbol, contract, direction, tick size, price and risk limits before dispatch. Never infer a BUY/SELL default from a failed parse.

## Execution lifecycle
Validation → durable signal identity → risk authorization → direct EA command → broker result → durable receipt. The EA must distinguish submitted/pending from filled and reconcile broker state before retrying unacknowledged work.

## Security
- Per-user webhook isolation, expiry/rotation and replay rejection must be tested.
- Unknown execution states fail closed.
- DEMO-only automatic execution; separately opted-in LIVE connection tests follow a distinct consent flow.
- Do not log activation codes, Telegram secrets, session identifiers or provider credentials.

Further guidance: [Architecture](ARCHITECTURE.md), [MT5 execution](MT5_EXECUTION.md) and [Public Release Checklist](PUBLIC_RELEASE_CHECKLIST.md).
