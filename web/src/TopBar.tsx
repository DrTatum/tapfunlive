import { useSession } from "./wallet";
import { formatEther } from "viem";
import { useTapBalance } from "./TapWallet";
import { useAutoReferrer } from "./Rewards";
import { useEffect, useState } from "react";
import { pub } from "./useTap";
import { factoryAbi } from "./abi/factory";
import { FACTORY } from "./config";
import { nameOf, useNames } from "./names";
import { musicOn, onMusic, startMusic, stopMusic } from "./intro/music";

const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

export function TopBar({ live }: { live?: boolean }) {
  const s = useSession();
  const bal = useTapBalance();
  useNames();
  useAutoReferrer(bal);
  const [music, setMusic] = useState(musicOn());
  useEffect(() => onMusic(setMusic), []);
  // After MetaMask: connecting X is the optional second step.
  const [xh, setXh] = useState<string | null>(null);
  useEffect(() => {
    if (!s.address || !FACTORY) return setXh(null);
    pub.readContract({ address: FACTORY as `0x${string}`, abi: factoryAbi, functionName: "xHandleOf", args: [s.address] })
      .then((h) => setXh(h as string)).catch(() => setXh(null));
  }, [s.address]);
  return (
    <header className="top">
      <a className="brand" href="/">
        TAP<span>FUN</span>LIVE
        {live && <i className="dot" />}
      </a>
      <nav className="nav">
        <a href="/?view=rounds">Rounds</a>
        <a href="/?view=create">Launch</a>
        <a href="/?view=house">House</a>
        <a href="/?view=vote">Vote</a>
        <a href="/?view=docs">Docs</a>
        {s.address && <a href="/?view=profile">Profile</a>}
      </nav>
      <button className="ghost music-toggle" title={music ? "Pause the music" : "Play the music"} onClick={() => (music ? stopMusic() : startMusic())}>{music ? "♪ on" : "♪ off"}</button>
      <div className="who">
        {s.address ? (
          <>
            {s.avatar && <img src={s.avatar} alt="" />}
            {bal != null && <a className="tw-chip" href="/?view=profile" title="Tap wallet balance">⚡ {Number(formatEther(bal)).toFixed(3)}</a>}
            <a className="who-name" href="/?view=profile">{nameOf(s.address) || (xh ? `@${xh}` : s.xHandle ? `@${s.xHandle}` : short(s.owner ?? s.address))}</a>
            <button className="ghost" onClick={s.logout}>Log out</button>
          </>
        ) : (
          <button className="primary" onClick={s.login} disabled={!s.ready}>
            {s.mode === "privy" ? "Log in" : "Connect wallet"}
          </button>
        )}
      </div>
    </header>
  );
}
