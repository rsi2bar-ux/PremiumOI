GAMMAX ULTIMATE 7.0  (V5.2.1 Primary + V6.1.1 Standby + GammaXBinery, merged + setup engine)
=============================================================================================
Deploy: flat upload to GitHub -> Render (render.yaml included, 10GB disk /var/data). Same env vars as V5.2.1
(Dhan client id / TOTP token etc). Optional: OPENAI_API_KEY for GPT analyst, VAPID keys for push.

NEW (engine.js, runs 24x7 inside the server)
 - Seeds 1m history from Dhan /charts/intraday (4 days) so EMA/Hull and 5m/15m trend are ready at start; 30s/15s bars built from live ticks.
 - RSI (4 sources: Price/Volume/OI/dOI, Pine-exact) x SMA, EMA15, Hull(55) on the entry TF; OI dominance (call-heavy / put-heavy).
 - Setup state machine (PE and mirrored CE): RSI x SMA cross inside OB/OS -> RSI exits 70/30 line -> completes when OI side + EMA + Hull + (5m or 15m) agree.
   ENTRY fires once per setup, inside the trigger window. Score = weighted confluence (trigger, OI, wall, dOI, EMA, Hull, RSI mid, 5m, 15m, 1m confirm, sweep).
 - OI walls (strongest call/put strikes), liquidity-sweep detector (swing high/low or wall poked and closed back = SL hunt), entry/SL/T1/T2 from walls.
 - Trade manager: 1R then trail over last 3 x 1m bars, EXIT WARN on Hull+EMA flip or OI flip, T1 alert, reverse-setup exit.
 - Executed data only (OI, dOI, volume, price). Depth/spoof data is not used for decisions.
 - Events persisted per day: <SNAPSHOT_DIR>/engine-events-YYYY-MM-DD.json ; settings in engine-config.json.
Routes: GET /api/engine/state | GET,POST /api/engine/config | GET /api/engine/events?date= | POST /api/engine/reset | POST /api/ai/review | GET /api/ai/status
Limits: one index chain is active at a time (POST /api/index to switch). Shortest native bar is the live-tick 30s (15s selectable, from ticks).
