# Signal → MT5 latency

Path of a Telegram signal until the EA calls `OrderSend`, with the expected cost of each hop
read from the code. "RTT" is one D1 round trip from the Worker (typically 5–30 ms, more when the
D1 primary is far from the Worker's colo). Costs are estimates, not measurements.

## Path

1. Telegram → `POST /api/telegram/webhook` (site Worker `drfx-company-site`): secret check, body read. ~1 ms CPU.
2. `routeTelegramSignal` (`site/src/signal-routing.mjs`): authorization query (member settings ⨝ user ⨝ license).
3. Parse (`parseSignalMessage`), freshness, management/edit branches. < 1 ms CPU.
4. Image only: `getFile` → download → Workers AI vision (`telegram-image-signal.mjs`).
5. `createAndDispatch` (`worker/src/command.mjs`): command row INSERT (durable before delivery, idempotent per source).
6. Durable Object `AgentHub` `/dispatch` (ingress Worker): license check (1 D1 query in the DO), `ws.send` on the EA's hibernatable WebSocket — a **push**, no polling.
7. EA (`mt5/DrFX_SignalBridge_EA.mq5`): non-blocking TLS socket read in `OnTimer` (and now `OnTick`) → `HandleCommand` → `HandleOpen` checks → `trade.Buy/Sell` (synchronous `OrderSend`).
8. After dispatch: `UPDATE commands … DELIVERED`, Telegram reply (sendWidget, fallback sendMessage).

## Before → after (text signal, private chat, one route)

| Hop | Before | After |
|---|---|---|
| Authorization query | 1 RTT | 1 RTT (now also returns route mode + exit policy) |
| Member language (`site_bot_preferences`) | 1 RTT, before dispatch | 0 on the trade path (read only for the reply) |
| Route mode (`ingress_connections`) | 1 RTT | 0 (sub-query of the authorization query) |
| Duplicate pre-check (`findExisting`) | 1 RTT | 0 (INSERT conflict is the check; same answers) |
| Exit policy (`memberExecutionSettings`) | 1 RTT | 0 (from the same `m.*` row) |
| Command INSERT | 1 RTT | 1 RTT |
| DO dispatch: license check + `ws.send` | ~1 RTT + DO hop (~5–20 ms) | unchanged |
| **Server, webhook → EA socket** | **~6 RTT + DO ≈ 50–200 ms** | **~3 RTT + DO ≈ 25–100 ms** |
| EA wait for next read | timer 50 ms (≈62 ms effective on Windows' 15.6 ms clock) → avg ~31 ms, worst ~62 ms | timer 25 ms (≈31 ms effective) + every tick → avg ≲ 15 ms, sub-tick on active symbols |
| EA checks before `OrderSend` | ~2–20 ms (7-day history scan for duplicates, GV flush, pending-ledger write) | unchanged (safety) |
| `OrderSend` to broker | broker-dependent, ~30–300 ms | unchanged |
| Webhook response held by Telegram reply | +1–2 Telegram API calls (~100–400 ms, up to 16 s on timeouts) | 0 (`ctx.waitUntil` after dispatch) |

Channel signals with N subscribed members: members were dispatched one after another
(member N waited for N−1 full dispatches + replies); they are now dispatched in parallel.

## Image signals

| Case | Before | After |
|---|---|---|
| Caption complete, cross-check on | vision on the trade path, budget 8 s getFile + 8 s download + 12 s AI (≤ 28 s) | one 6 s budget (`TELEGRAM_CROSSCHECK_TIMEOUT_MS`); timeout → caption used, as when vision is unavailable; mismatch still needs Confirm |
| Chart only | ≤ 28 s worst case; largest photo ≤ 2560 px | one 12 s budget; smallest photo with long side ≥ 1280 px (typically ~3–4× fewer bytes than 2560 px) → shorter download and vision input; never opens before the owner taps Confirm |
| Vision call itself | ~1.5–6 s (llama-4-scout) | unchanged — the dominant cost of any image signal |

## Biggest wins

1. Image signals: the vision call dominates (seconds). Smaller photo + single deadline cut the tail; nothing removes the model time itself without dropping the safety cross-check.
2. Text signals: 3 fewer sequential D1 round trips before the EA socket (≈ 30–100 ms) and no Telegram reply in front of the webhook response.
3. Channels with several members: parallel instead of serial dispatch (largest absolute win at N ≥ 3).
4. EA: ~15–30 ms less average pickup delay (25 ms timer + per-tick read).

## Not changed (deliberately)

- Command INSERT stays before delivery: receipts and replays need the row, and it is the idempotency key.
- The hub's per-dispatch license query stays (revocation must stop execution immediately).
- EA keeps synchronous `OrderSend`: the `SUBMITTED` receipt, position identity and pending ledger depend on its result; `OrderSendAsync` would not open the position sooner at the broker.
- EA safety checks (expiry, side/target geometry, price beyond SL, price deviation, entry zone, netting, duplicate history scan, DEMO gate, max trades, daily drawdown) are unchanged.
