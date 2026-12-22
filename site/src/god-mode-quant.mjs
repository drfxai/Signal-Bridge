// God Mode Quant product page — /god-mode-quant
// English only. Facts only: 16 strategies, Position Guard, demo video.
// No pricing and no profit claims on this page.
const STRATEGIES = [
  'Scalper', 'DRS', 'Wyckoff', 'ICT', 'LIT', 'CRT', 'QM', 'Turtle Soup',
  'Po3', 'SMT', 'Silver Bullet', 'Breaker', 'S&D', 'VWAP', 'Volume Delta', 'ORB',
];

export const GOD_MODE_QUANT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>God Mode Quant — 16-Strategy TradingView Indicator | DrFXAi</title>
<meta name="description" content="God Mode Quant is a TradingView indicator that watches your open trade with 16 strategies at once. Position Guard holds, tightens or exits as the strategies turn.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@300;400;500;600;700&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root{
    --bg:#07090d; --panel:#0d1117; --panel2:#11161f; --line:#232a36;
    --gold:#d4af37; --gold-light:#ffe69e; --text:#e8ecf3; --muted:#9aa6b8;
    --green:#38db9e; --amber:#f5c542; --red:#f3897e;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:var(--bg);color:var(--text);font-family:'Plus Jakarta Sans',system-ui,sans-serif;line-height:1.65}
  a{color:var(--gold-light)}
  .wrap{max-width:1080px;margin:0 auto;padding:0 20px}
  header{border-bottom:1px solid var(--line);padding:18px 0}
  header .wrap{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
  .brand{font-weight:700;letter-spacing:.04em;color:var(--text);text-decoration:none}
  .brand span{color:var(--gold)}
  nav a{color:var(--muted);text-decoration:none;margin-left:22px;font-size:.95rem}
  nav a:hover{color:var(--gold-light)}
  .hero{padding:72px 0 48px;text-align:center}
  .eyebrow{font-family:'JetBrains Mono',monospace;color:var(--gold);letter-spacing:.22em;font-size:.78rem;text-transform:uppercase}
  h1{font-family:'Instrument Serif',serif;font-weight:400;font-size:clamp(2.6rem,6vw,4.4rem);line-height:1.08;margin:16px 0}
  h1 em{color:var(--gold-light)}
  .lead{color:var(--muted);max-width:720px;margin:0 auto;font-size:1.12rem}
  .cta{display:inline-block;margin-top:32px;background:linear-gradient(135deg,var(--gold),#a8842a);color:#141005;
       font-weight:700;text-decoration:none;padding:14px 34px;border-radius:999px}
  .cta:hover{filter:brightness(1.1)}
  .cta-ghost{display:inline-block;margin-top:32px;margin-left:12px;border:1px solid var(--line);color:var(--text);
       font-weight:600;text-decoration:none;padding:14px 30px;border-radius:999px}
  section{padding:44px 0}
  h2{font-family:'Instrument Serif',serif;font-weight:400;font-size:2.1rem;margin-bottom:12px}
  h2 em{color:var(--gold-light)}
  .sub{color:var(--muted);max-width:760px;margin-bottom:28px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
  .chip{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 14px;text-align:center;
        font-family:'JetBrains Mono',monospace;font-size:.92rem}
  .chip b{display:block;color:var(--gold);font-size:.72rem;letter-spacing:.18em;margin-bottom:6px;font-weight:600}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:26px}
  .card h3{font-family:'JetBrains Mono',monospace;letter-spacing:.14em;font-size:1rem;margin-bottom:10px}
  .card p{color:var(--muted)}
  .hold h3{color:var(--green)} .tighten h3{color:var(--amber)} .exit h3{color:var(--red)}
  .video{position:relative;aspect-ratio:16/9;background:var(--panel2);border:1px solid var(--line);
         border-radius:18px;overflow:hidden}
  .video iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
  .steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
  .step{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:24px}
  .step b{color:var(--gold);font-family:'JetBrains Mono',monospace}
  .step p{color:var(--muted);margin-top:8px}
  .final{text-align:center;background:var(--panel);border:1px solid var(--line);border-radius:22px;padding:52px 24px}
  footer{border-top:1px solid var(--line);padding:30px 0 44px;color:var(--muted);font-size:.9rem}
  .risk{max-width:820px}
</style>
</head>
<body>
<header>
  <div class="wrap">
    <a class="brand" href="/">DrFX<span>Ai</span></a>
    <nav>
      <a href="/#scalper">Scalper Pro</a>
      <a href="/#plans">Signal Bridge</a>
      <a href="https://t.me/Drfxai">Telegram</a>
    </nav>
  </div>
</header>

<main class="wrap">
  <div class="hero">
    <p class="eyebrow">TradingView Indicator</p>
    <h1>God Mode <em>Quant</em></h1>
    <p class="lead">Most traders learn entries. Very few learn exits. God Mode Quant watches your open
    trade with 16 strategies at once, so the position is managed even while you sleep.</p>
    <a class="cta" href="https://t.me/Drfxai">Get it on Telegram</a>
    <a class="cta-ghost" href="https://youtu.be/C5nGK47NL_k">Watch the demo</a>
  </div>

  <section>
    <h2>16 strategies, <em>one verdict</em></h2>
    <p class="sub">Every strategy inside God Mode Quant votes on your trade in real time.
    When they agree, you hold with confidence. When they start to turn, you know before the reversal does the damage.</p>
    <div class="grid">
${STRATEGIES.map((name, i) => `      <div class="chip"><b>${String(i + 1).padStart(2, '0')}</b>${name}</div>`).join('\n')}
    </div>
  </section>

  <section>
    <h2>Position Guard: <em>your trade's night shift</em></h2>
    <p class="sub">Your trade was green at midnight. At 3:12 AM it hit stop loss. Position Guard replays that
    same night differently — it reacts as the strategies turn, step by step.</p>
    <div class="cards">
      <div class="card hold">
        <h3>HOLD</h3>
        <p>All 16 strategies agree with the trade. Nothing changes — the position runs with its original stop and target.</p>
      </div>
      <div class="card tighten">
        <h3>TIGHTEN</h3>
        <p>One strategy turns against the trade. The stop moves to your entry and the risk comes off the table.</p>
      </div>
      <div class="card exit">
        <h3>EXIT</h3>
        <p>A second strategy turns. The trade closes on the candle close — before the reversal reaches your old stop.</p>
      </div>
    </div>
  </section>

  <section>
    <h2>See it <em>in action</em></h2>
    <p class="sub">The same XAUUSD trade, replayed with Position Guard switched on.</p>
    <div class="video">
      <iframe src="https://www.youtube-nocookie.com/embed/C5nGK47NL_k"
        title="Your Trade Was Green at Midnight. At 3:12 AM It Hit Stop Loss. (Here's the Fix)"
        loading="lazy" allowfullscreen
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerpolicy="strict-origin-when-cross-origin"></iframe>
    </div>
  </section>

  <section>
    <h2>How it <em>works</em></h2>
    <div class="steps">
      <div class="step"><b>01</b><p>Add God Mode Quant to your TradingView chart and set your entry, stop and target — stop smaller than target.</p></div>
      <div class="step"><b>02</b><p>The 16 strategies monitor the position candle by candle and vote HOLD, TIGHTEN or EXIT.</p></div>
      <div class="step"><b>03</b><p>Follow the guard: hold while they agree, tighten when one turns, exit when the second one does.</p></div>
    </div>
  </section>

  <section>
    <div class="final">
      <h2>Give your trade a <em>night shift</em></h2>
      <p class="sub" style="margin:0 auto">Questions, access and community — everything is on Telegram.</p>
      <a class="cta" href="https://t.me/Drfxai">Join @Drfxai on Telegram</a>
    </div>
  </section>
</main>

<footer>
  <div class="wrap">
    <p class="risk">Prices and levels shown in the video are illustrative. Trading involves risk and you can lose
    money. This page is not financial advice. Test on a demo account first.</p>
    <p style="margin-top:14px">© DrFXAi — <a href="/">drfxai.top</a></p>
  </div>
</footer>
</body>
</html>
`;
