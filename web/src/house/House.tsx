import { useState } from "react";
import { TopBar } from "../TopBar";
import { Keno } from "./games/Keno";
import { HiLo } from "./games/HiLo";
import { Mines } from "./games/Mines";
import { Plinko } from "./games/Plinko";
import { Blackjack } from "./games/Blackjack";
import { MACAU_TABLES, MacauTable, type TableId } from "./games/Macau";
import { Wallet } from "./ui";
import { rotateSeeds, seedInfo } from "./fair";

type GameId = "keno" | "hilo" | "mines" | "plinko" | "blackjack" | TableId;
const ORIGINALS: { id: GameId; name: string; tag: string; jp: string }[] = [
  { id: "keno", name: "Kimmy Keno", tag: "with Kimmy the poodle", jp: "キミー・ケノ" },
  { id: "hilo", name: "Hi-Lo", tag: "call the next card", jp: "ハイ＆ロー" },
  { id: "mines", name: "Mines", tag: "gems or bombs", jp: "マインズ" },
  { id: "plinko", name: "Plinko", tag: "up to 1,000×", jp: "プリンコ" },
  { id: "blackjack", name: "Blackjack", tag: "3:2 blackjack", jp: "ブラックジャック" },
];

/**
 * The House: one casino over every Tap Fun Live launch. Bets are in BNB only; launched tokens never touch the tables.
 * Each token's share of its trading tax funds the bankroll, and the house edge buys those tokens back.
 */
export function House() {
  const q = new URLSearchParams(location.search).get("g") as GameId | null;
  const [game, setGame] = useState<GameId>(q ?? "keno");
  const [fair, setFair] = useState(false);
  const go = (g: GameId) => { setGame(g); history.replaceState(null, "", `/?view=house&g=${g}`); };
  const s = seedInfo();

  return (
    <div className="page house manga">
      <TopBar />
      <section className="house-hero splash">
        <div className="sfx sfx-1" aria-hidden>ドドド</div>
        <div className="sfx sfx-2" aria-hidden>ゴゴゴ</div>
        <img className="hero-girl b" src="/mascots/b-chan.webp" alt="" />
        <img className="hero-girl s" src="/mascots/s-chan.webp" alt="" />
        <div className="hero-copy">
          <span className="eyebrow">THE HOUSE · PRACTICE MODE · ザ・ハウス</span>
          <h1><span>One casino</span><span>for every launch!</span></h1>
          <p>
            Play in BNB. Every token launched on Tap Fun Live funds the bankroll with part of its trading tax, and the
            house edge buys those tokens back and burns them. Tokens are never used as chips, so nobody can pump one to
            win at the tables.
          </p>
        </div>
        <div className="bubble b-say" aria-hidden>Welcome in! ☆</div>
        <div className="bubble s-say" aria-hidden>Don't lose it all~ ♡</div>
        <Wallet />
      </section>

      <nav className="house-lobby">
        <div>
          <span className="lobby-h">Originals<em>オリジナル</em></span>
          {ORIGINALS.map((g) => (
            <button key={g.id} className={game === g.id ? "on" : ""} onClick={() => go(g.id)}><i>{g.jp}</i><b>{g.name}</b><small>{g.tag}</small></button>
          ))}
        </div>
        <div>
          <span className="lobby-h">Macau<em>澳门</em></span>
          {MACAU_TABLES.map((t) => (
            <button key={t.id} className={game === t.id ? "on" : ""} onClick={() => go(t.id)}><i>{t.zh}</i><b>{t.name}</b><small>Macau table</small></button>
          ))}
        </div>
      </nav>

      {game === "keno" && <Keno />}
      {game === "hilo" && <HiLo />}
      {game === "mines" && <Mines />}
      {game === "plinko" && <Plinko />}
      {game === "blackjack" && <Blackjack />}
      {MACAU_TABLES.some((t) => t.id === game) && <MacauTable key={game} game={game as TableId} />}

      <section className="panel">
        <h2>How the House pays the tokens</h2>
        <ol className="house-flow">
          <li><b>Launch.</b> A token sells out its tap round and goes live on PancakeSwap.</li>
          <li><b>Fund.</b> Part of every trade's tax arrives in BNB and goes into the House bankroll, credited to that token.</li>
          <li><b>Play.</b> Everyone bets in BNB at the tables above. The edge is 1–3% depending on the game.</li>
          <li><b>Buy back.</b> The House keeps 50% of table profit to run the casino. The other 50% is split across tokens by how much each funded, and spent on small, regular buybacks that are burned, with part going to each token's creator.</li>
        </ol>
        <p className="muted small">
          Practice mode: play chips in this browser, same rules and maths as the live casino. Live mode (real test BNB,
          deposits and withdrawals) switches on when the House server is running.
        </p>
      </section>

      <section className="panel">
        <h2>Provably fair</h2>
        <p className="muted small">
          Every round uses HMAC-SHA256(server seed, client seed:nonce), the same as the live casino. Rotate to reveal the
          server seed and check any past round.
        </p>
        <dl>
          <dt>Server seed hash</dt><dd><code>{s.serverHash.slice(0, 32)}…</code></dd>
          <dt>Client seed</dt><dd><code>{s.client}</code> · nonce {s.nonce}</dd>
          {s.prevServer && <><dt>Previous server seed</dt><dd><code>{s.prevServer}</code> (client {s.prevClient}, nonces 0–{(s.prevNonce ?? 1) - 1})</dd></>}
        </dl>
        <button onClick={() => { rotateSeeds(); setFair(!fair); }}>Rotate seeds</button>
      </section>
    </div>
  );
}
