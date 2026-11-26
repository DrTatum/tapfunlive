import { useEffect, useRef, useState } from "react";
import { Logo3D } from "./Logo3D";
import { audio } from "./sfx";
import { startMusic, stopMusic, musicWanted } from "./music";
import "./intro.css";

type Phase = "flap" | "logo" | "title" | "out";
type Pop = { id: number; buy: boolean; text: string; x: number; y: number };

const TARGET = 3900; // the demo round: a $3,900 raise
const TICK_MS = 125; // 8 taps a second

/**
 * Boot sequence: "built on Flap" → the neon voxel TAP spins in → full-screen title card. B-chan and S-chan
 * flank the logo, four HUD cards show the two keys, and simulated taps at 8 a second (+$100 buys, −$20
 * sells) fill the launch meter. At 100% it's LIFTOFF, then PRESS B TO START. Japanese lives here only.
 */
export function Intro({ onDone }: { onDone(): void }) {
  const [phase, setPhase] = useState<Phase>("flap");
  const [sound, setSound] = useState(false);
  const [flapLogo, setFlapLogo] = useState<"svg" | "png" | "text">("svg");
  const [raised, setRaised] = useState(0);
  const [counts, setCounts] = useState({ b: 0, s: 0 });
  const [pops, setPops] = useState<Pop[]>([]);
  const [hit, setHit] = useState<"tl" | "tr" | "bl" | "br" | null>(null);
  const popId = useRef(0);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const full = raised >= TARGET;

  const finish = () => {
    setPhase("out");
    setTimeout(onDone, 420);
  };
  const enableSound = () => {
    if (audio() && musicWanted()) { startMusic(); setSound(true); }
  };

  useEffect(() => {
    if (phase === "flap") {
      const id = setTimeout(() => setPhase("logo"), 2200);
      return () => clearTimeout(id);
    }
  }, [phase]);

  // the demo round: taps at 8/s until the meter is full
  useEffect(() => {
    if (phase !== "title") return;
    let r = 0, k = 0;
    const id = setInterval(() => {
      k++;
      const sell = r > 600 && k % 5 === 3;
      const quick = !sell && k % 7 === 6;
      const amount = sell ? (k % 2 ? 20 : 10) : quick ? 10 : 100;
      r = Math.max(0, Math.min(TARGET, r + (sell ? -amount : amount)));
      setRaised(r);
      setCounts((c) => (sell ? { ...c, s: c.s + 1 } : { ...c, b: c.b + 1 }));
      const card = sell ? (amount === 20 ? "tr" : "br") : quick ? "bl" : "tl";
      setHit(card);
      const pid = ++popId.current;
      const pop = {
        id: pid, buy: !sell, text: `${sell ? "−" : "+"}$${amount}`,
        x: (card === "tl" || card === "bl" ? 6 : 78) + Math.random() * 10,
        y: (card === "tl" || card === "tr" ? 42 : 60) + Math.random() * 6,
      };
      setPops((ps) => [...ps.slice(-14), pop]);
      setTimeout(() => setPops((ps) => ps.filter((p) => p.id !== pid)), 900);
      if (r >= TARGET) {
        clearInterval(id);
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [phase]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") return finish();
      if (phase === "title" && (e.key.toLowerCase() === "b" || e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        return finish();
      }
      if (!sound) enableSound();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  const pct = Math.round((raised / TARGET) * 100);

  return (
    <div
      className={`intro phase-${phase} ${full ? "full" : ""}`}
      onPointerDown={() => {
        if (phase === "title") finish();
        else if (!sound) enableSound();
      }}
    >
      <div className="scanlines" />

      {phase === "flap" && (
        <div className="flap">
          <small>built on</small>
          {flapLogo === "text" ? (
            <strong className="flap-text">FLAP</strong>
          ) : (
            <img
              src={flapLogo === "svg" ? "/brand/flap-logo.svg" : "/brand/flap-logo.png"}
              alt="Flap"
              onError={() => setFlapLogo((f) => (f === "svg" ? "png" : "text"))}
            />
          )}
          <small className="jp">プール・ローンチ</small>
        </div>
      )}

      {phase !== "flap" && (
        <>
          <div className="nebula" />
          <div className="speedlines" />
          <div className="floaters" aria-hidden>
            {Array.from({ length: 16 }, (_, i) => (
              <i key={i} className={`c${i % 4}`} style={{ left: `${(i * 61) % 100}%`, top: `${(i * 37) % 100}%`, animationDelay: `${-(i % 8) * 0.7}s` }} />
            ))}
          </div>
          <Logo3D sound={sound} onLanded={() => setPhase("title")} />

          <div className="mascot left">
            <img src="/mascots/b-chan.webp" alt="B-chan" draggable={false} />
            <span className="tag b">★ B-chan</span>
          </div>
          <div className="mascot right">
            <img src="/mascots/s-chan.webp" alt="S-chan" draggable={false} />
            <span className="tag s">S-chan ♥</span>
          </div>

          <div className="title-top">
            <div className="kana">タップ・ファン・ライブ</div>
            <div className="sub"><i />TAP FUN LIVE<i /></div>
          </div>

          <div className="hud-col left">
            <Hud k="TAP BUY" v="+100" buy hit={hit === "tl"} n={counts.b} />
            <Hud k="QUICK BUY" v="+10" buy hit={hit === "bl"} />
          </div>
          <div className="hud-col right">
            <Hud k="TAP SELL" v="−20" hit={hit === "tr"} n={counts.s} />
            <Hud k="QUICK SELL" v="−10" hit={hit === "br"} />
          </div>

          <div className="pops" aria-hidden>
            {pops.map((p) => (
              <span key={p.id} className={`pop ${p.buy ? "buy" : "sell"}`} style={{ left: `${p.x}%`, top: `${p.y}%` }}>{p.text}</span>
            ))}
          </div>

          <div className="title">
            <div className="headline">2 KEYS. <em>1 LAUNCH.</em></div>
            <div className="tagline">今すぐタップして、ファンと一緒にライブを作ろう!</div>
            <div className="meter">
              <div className="meter-head">
                <span>{full ? <b className="liftoff">LIFTOFF!! 発射!!</b> : "LAUNCH METER · B +$100 · S −$20"}</span>
                <span>${raised.toLocaleString("en-US")} / ${TARGET.toLocaleString("en-US")} · {counts.b} B · {counts.s} S</span>
              </div>
              <div className="meter-bar"><div style={{ width: `${pct}%` }} /></div>
            </div>
            <button
              className="launch"
              onPointerDown={(e) => {
                e.stopPropagation();
                finish();
              }}
            >
              LAUNCH APP <span>→</span>
            </button>
            <div className="hint">or press <b>B</b></div>
            <div className="trio"><span>☆ TAP</span><i /><span>♡ FUN</span><i /><span>((•)) LIVE</span></div>
          </div>
        </>
      )}

      <div className="chips">
        <button
          className="chip"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (sound) { stopMusic(); setSound(false); }
            else { if (audio()) { startMusic(); setSound(true); } }
          }}
        >
          {sound ? "♪ music on" : "♪ tap for music"}
        </button>
        <button
          className="chip"
          onPointerDown={(e) => {
            e.stopPropagation();
            finish();
          }}
        >
          SKIP ▸▸
        </button>
      </div>
    </div>
  );
}

function Hud({ k, v, buy, hit, n }: { k: string; v: string; buy?: boolean; hit: boolean; n?: number }) {
  return (
    <div className={`hud ${buy ? "buy" : "sell"} ${hit ? "hit" : ""}`}>
      <div className="hud-text">
        <span className="hud-k">{k}{n != null && <em>×{n}</em>}</span>
        <b><i>{buy ? "+" : "−"}</i>${v.replace(/^[+−]/, "")}</b>
      </div>
      <span className="cube" />
    </div>
  );
}
