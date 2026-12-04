# SL / TP as pips or points

Traders type fast: `Gold buy now sl 30 pips tp 3761`, `gold sell market sl30pips tp1 30p tp2 60p`,
`XAUUSD long cmp SL: 25 pip TP 30/60/90 pips`, `طلا خرید حد ضرر ۳۰ پیپ تارگت ۵۰ پیپ`.
Every signal input that shares the parser understands this: Telegram text, image captions, the
image cross-check / chart-only reading, the member preview, the plain-text and simple-JSON
ingress (`"sl":"30 pips"` or `sl_pips` / `tp1_pips` / `tp2_pips` / `tp3_pips`).

## What is recognised
- Labels: `SL`, `stop loss`, `stop`, `TP`, `TP1`–`TP3`, `target`, `take profit`, Persian/Arabic labels the parser already reads.
- Units (case-insensitive, with or without space or colon): `pips`, `pip`, `p`, `پیپ` → pips; `points`, `point`, `pts`, `pt`, `پوینت` → points.
- Lists: `TP 30/60/90 pips` → TP1–TP3 (at most three).
- Side synonyms `long`/`short`; market words `now`, `market`, `@ market`, `cmp`, `mkt`.
- Mixed is allowed: `sl 30 pips tp 3761`, `SL 3740 TP1 30 pips TP2 3770`.

## Meaning
A pip or point value is a **distance from the real entry**: BUY → SL below, TP above; SELL → the reverse.
The bridge sends the distance in the EA command (wire fields 31–34) and the EA turns it into a price
at `OrderSend` time from the live Ask (BUY) / Bid (SELL), or from the zone LIMIT price when an entry
zone becomes a LIMIT. No extra network round trip is added; the Telegram fast path (dispatch before
reply) is unchanged. All EA checks (SL/target crossed, target order, deviation, zone geometry, stops
level, risk sizing) then run on the converted prices. Only EAs advertising `pip-distance-v1` receive
such commands; an older EA would read SL 0, so the hub never sends it (`EA_UPDATE_REQUIRED`).

With a stated entry or zone the bridge also checks geometry and target order on the approximate
levels; against a zone, every pip distance must be wider than the zone. A pip distance larger than
50 % of the entry is `DISTANCE_TOO_LARGE`.

## Pip size
| Instrument | 1 pip |
| --- | --- |
| XAUUSD (gold) | 0.1 (30 pips = 3.00) |
| XAGUSD (silver) | 0.01 |
| FX pairs quoted in JPY | 0.01 |
| Other FX pairs | 0.0001 |
| Indices (US30, NAS100) and crypto (BTCUSD, ETHUSD) | 1.0 |

Override per deployment with the variable `SIGNAL_PIP_SIZES`, a JSON object such as
`{"XAUUSD":0.1,"US30":1}`. A **point** is always the broker symbol's own `SYMBOL_POINT`, applied by the EA.

## Safety
- A bare SL/TP number that is more than 50 % away from the stated entry, or from the other levels
  when there is no entry (`sl 30 tp 3761`), is refused as `LEVEL_LOOKS_LIKE_PIPS` with the field named
  ("SL 30: This looks like pips, not a price…"); it is never delivered.
- The EA (from 0.33.0) refuses an OPEN with no stop, and any SL/TP more than 50 % from the live price.
- Edits of a signal message move SL/TP to prices; an edit written in pips is `EDIT_DISTANCE_REQUIRES_PRICE`.

## Bot reply
`Recognized: BUY XAUUSD` · `Entry market · SL 30 pips (≈ entry − 3.00)` · `TP 3761`.
