# SignalBridge — Telegram Connector
Version 3 · 2026-10-28

## Available now: Telegram Bot Connector

The Bot connector is the supported production path.

Flow:

```text
Telegram Bot update
      ↓
SignalBridge Cloudflare ingress
      ↓
Deterministic parser + allowlist
      ↓
Durable command
      ↓
Direct WebSocket
      ↓
MT5 SignalBridge EA
```

Pairing is explicit. A chat/channel cannot silently claim an execution route.

In a verified group or supergroup only the route owner's own messages, anonymous-admin posts (sent as the group) and channel posts can open, manage, close or edit trades; other members are ignored silently (`GROUP_SENDER_NOT_AUTHORIZED`). See [Integration Contract](API_CONTRACT.md#telegram-signals).

Supported deterministic parser languages currently include English, Persian and Arabic for the documented signal format.

Recognized layouts include emoji/RTL posts (`🥇 XAUUSD — SELL`, `📍 Entry: 3639 – 3649`), unlabelled zones (`SELL GOLD 3640-3650`), `Buy now @ price`, pipe/slash/comma target lists, one-target-per-line lists, `TP1..TP3` / `TP 1` / `Target 1` / `هدف اول` / `الهدف الأول`, `SL` / `Stop` / `S/L` / `حد ضرر` / `استاپ` / `وقف الخسارة`, Persian and Arabic digits, and provider timestamp lines. Chart photos are read via Workers AI when no usable caption exists; a signal read only from a chart image never opens by itself: the owner gets a private Confirm / Reject warning showing the transcribed side, symbol, entry, SL and TPs, and it opens only on Confirm (`IMAGE_SIGNAL_REQUIRES_CONFIRM` when no warning can be sent). See [Integration Contract](API_CONTRACT.md#telegram-signals) for freshness, image, reply-management and edit rules; the table-driven cases live in `tests/telegram-signal-formats.test.mjs`.

## Telegram Web App

The Telegram Web App is the mobile-first control surface for:

- MT5 EA status;
- recent signals;
- execution receipts;
- route state;
- pairing shortcuts;
- subscription state.

Prototype:

`design/telegram-webapp.html`

Bot UX reference:

`design/telegram-bot-flow.html`

## Telegram Account Connector — MTProto

**Status: Coming Soon / inactive.**

The product UI may show this option to communicate roadmap direction, but clicking it must only display a Coming Soon message.

The current release must not:

- request a personal Telegram phone number;
- request API ID / API Hash;
- create or upload a Telegram session;
- monitor a personal account;
- expose an MTProto backend endpoint.

## Short forms: pips and points

`Gold buy now sl 30 pips tp 3761`, `sl30pips`, `tp2 60p`, `tp 30/60/90 pips`, `sl 300 points` are read as distances from the real fill, converted by the EA at order time. See [`PIP_DISTANCE_SLTP.md`](PIP_DISTANCE_SLTP.md) for units, pip sizes and the safety rules.

## Safety

Telegram messages never go straight to a broker. They enter the same canonical validation, persistence, risk and MT5 execution pipeline as TradingView.
