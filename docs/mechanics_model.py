"""Tap Fun Live mechanics model. Mirrors TapCurve.sol / TapLauncher.sol. Run: python3 mechanics_model.py"""
import math, sys
N=1_000_000_000; S=0.6*N; P=0.4*N
BNB=600.0; T=float(sys.argv[1]) if len(sys.argv)>1 else 6.5
CAP=float(sys.argv[2]) if len(sys.argv)>2 else 250
BUY_USD=100; SELL_USD=20; FEE=0.03
def R(s): x=s/S; return T*(2*x+x*x)/3
def sold_at(r): return S*(math.sqrt(1+3*r/T)-1)
def price(s): return 2*T/(3*S)*(1+s/S)
out=[]
p=lambda *a: out.append(" ".join(str(x) for x in a))
p("## Curve"); p(f"target T={T} BNB (${T*BNB:,.0f}), curve S={S:,.0f}, pool P={P:,.0f}")
p0=price(0); pend=price(S); popen=T/P
p(f"start price  {p0:.3e} BNB  FDV ${p0*N*BNB:,.0f}")
p(f"end price    {pend:.3e} BNB  FDV ${pend*N*BNB:,.0f}  (2.0x start)")
p(f"avg curve    {T/S:.3e} BNB  FDV ${T/S*N*BNB:,.0f}")
p(f"pool opens   {popen:.3e} BNB  FDV ${popen*N*BNB:,.0f}  = {popen/pend:.3f}x last tap, {popen/(T/S):.2f}x avg, {popen/p0:.2f}x first")
p(f"min B taps to launch: {math.ceil(T*BNB/BUY_USD)}")
p("\n## What one $100 B tap gets, by when it lands")
for f in [0,0.25,0.5,0.75,0.95]:
    s0=sold_at(f*T); s1=sold_at(min(T,f*T+BUY_USD/BNB)); tok=s1-s0
    p(f"raise {f*100:>3.0f}% -> {tok:>12,.0f} tokens; worth ${tok*popen*BNB:,.0f} at pool open ({tok*popen*BNB/BUY_USD:.2f}x)")
p("\n## Exit friction pre-launch (S cap $20, 3% fee)")
for usd in [100,500,2000]:
    taps=math.ceil(usd/SELL_USD)
    for tps in [8,2]:
        p(f"${usd} position: {taps} S taps, >= {taps/tps:.1f} s at {tps} taps/s; fee lost ${usd*FEE:.0f}")
p("\n## Round-trip / wash cost")
p(f"buy $100 then sell all: lose 3% = ${BUY_USD*FEE:.2f} + gas; a bot cycling at 8 taps/s (1 B + 5 S per cycle) pays ${BUY_USD*FEE*8/6*3600:,.0f}/hr into launch liquidity")
p("\n## Post-launch dump impact (x*y=k pool, Q=T BNB, P tokens)")
Q=T
def dump(tokens):
    newP=P+tokens; bnb_out=Q-Q*P/newP; px=(Q-bnb_out)/newP
    return bnb_out, px/popen
for label,frac in [("all curve tokens (no vesting)",1.0),("25% TGE unlock",0.25),(f"one capped wallet (${CAP:.0f}) at TGE",None)]:
    tok = S*frac if frac else (CAP/BNB)/T*S*0.25*1.3   # ~ a capped holder bought mid-curve
    b,ratio=dump(tok)
    p(f"{label:38s}: sells {tok:,.0f} -> price to {ratio*100:.0f}% of open, {b:.2f} BNB out")
p("\n## Sybil cost with X binding")
for accounts in [1,10,50]:
    p(f"{accounts:>3} X accounts -> max ${accounts*CAP:,.0f} of curve at ${CAP:.0f} wallet cap ({accounts*CAP/(T*BNB)*100:.0f}% of the raise)")
p("\n## Liquidity floor (Flap): creationFloor = $750*m*N/P, graduationFloor = $1500*m*N/P")
for m in [1.0,0.5,0.25]:
    cf=750*m*N/P; gf=1500*m*N/P
    p(f"multiplier {m}: creation ${cf:,.0f} ({cf/BNB:.2f} BNB), graduated ${gf:,.0f} ({gf/BNB:.2f} BNB)")
print("\n".join(out))
