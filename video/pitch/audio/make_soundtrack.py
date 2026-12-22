"""notrail PITCH soundtrack (fork of ../../film/audio/make_soundtrack.py: same instruments, same intro, longer form).
Form: film intro (curious plucks → trail snap → Zip lands → "shh…" mute → zipper → clack → wordmark) → the problem (half-time,
D minor, tense) → the idea (the F-major groove opens up) → promise hit → live demo (groove bed, hook on alternate phrases) →
receipts (breakdown) → architecture (groove, arps, no hook) → threat model (minor bed) → tracks (full groove + hook) → next →
end chord. Original film notes follow.
notrail film soundtrack — synthesised from scratch with numpy/scipy (no samples, no copyrighted music).
Bouncy toy-pop at 120 BPM in F major (beat = 0.5 s = 15 video frames, so every cut of the film lands on a beat):
marimba hook, clean Karplus-Strong plucks, round sine bass, soft kick / clap / shaker, a quiet saw pad with kick ducking.
Shape: curious muted plucks (the wallet, the buy) → the red trail snaps (low thump, D-minor suspense, watchers pop) →
Zip drops in (marimba lift) → "shh…" — the music stops dead → the zipper: a real click-train zipper whose tooth rate
follows Zip's ride → clack + ding → the butter wipe → wordmark hit, full groove with the hook under the app beats →
the promise hit → end card: final chord, bell sparkle, ring-out.
Sound events come from the film (timeline_WxH.json, written by capture.mjs from window.FILM.sfx).
Master: BS.1770 integrated -15 LUFS, limiter, true-peak headroom for the AAC encode.
usage: python -X utf8 make_soundtrack.py [h|v] -> audio/soundtrack_{h|v}.wav (48 kHz stereo)
"""
import os, json, sys
import numpy as np
from scipy.signal import butter, sosfilt, lfilter, resample_poly, fftconvolve
from scipy.ndimage import minimum_filter1d
from scipy.io import wavfile

HERE = os.path.dirname(os.path.abspath(__file__))
CUTK = "pitch"
TL = json.load(open(os.path.join(HERE, "..", "timeline.json"), encoding="utf8"))
SR, FPS = 48000, TL.get("fps", 30)
DUR = TL["TOTAL"] / FPS
N = int(SR * DUR)
CUT = dict(zip(TL["ids"], TL["cuts"]))
SFX = TL.get("sfx", [])
L = np.zeros((2, N))
DUCK = np.ones(N)
PADBUS = np.zeros((2, N))
MUTE = np.ones(N)          # the "shh": music bus gain (sfx are not muted)
MUS = np.zeros((2, N))     # music bus
rng = np.random.default_rng(7)

BPM = 120; B = 60 / BPM; E = B / 2; S16 = B / 4; BAR = 4 * B


def fr(f): return f / FPS
def lp(x, f, o=2): return sosfilt(butter(o, min(f, SR / 2 - 200), "low", fs=SR, output="sos"), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, "high", fs=SR, output="sos"), x)
def bp(x, a, b, o=2): return sosfilt(butter(o, [a, min(b, SR / 2 - 200)], "band", fs=SR, output="sos"), x)
def tt(d): return np.arange(max(1, int(d * SR))) / SR
def hz(m): return 440 * 2 ** ((m - 69) / 12)


def add(t, sig, g=1.0, pan=0.0, bus=None):
    i = int(round(t * SR))
    if i >= N or i + len(sig) <= 0: return
    if i < 0: sig, i = sig[-i:], 0
    sig = sig[:N - i]
    lg, rg = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    tgt = L if bus is None else bus
    tgt[0, i:i + len(sig)] += sig * g * lg * 1.414
    tgt[1, i:i + len(sig)] += sig * g * rg * 1.414


def m_add(t, sig, g=1.0, pan=0.0): add(t, sig, g, pan, MUS)


def duck(t, depth=.5, rel=.2):
    i = int(t * SR); n = int(rel * 1.6 * SR)
    if i >= N: return
    env = 1 - depth * np.exp(-np.arange(min(n, N - i)) / (rel * SR / 3))
    DUCK[i:i + len(env)] = np.minimum(DUCK[i:i + len(env)], env)


def saw(freq, t, ph=0.0):
    p = (freq * t + ph) % 1.0
    return 2 * p - 1


# ------------------------------------------------------------------ instruments
def marimba(m, d=.5, v=1.0):
    t = tt(d); f = hz(m)
    body = np.sin(2 * np.pi * f * t) * np.exp(-t / .22)
    over = np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-t / .03) * .45 + np.sin(2 * np.pi * f * 9.2 * t) * np.exp(-t / .008) * .2
    return (body + over) * np.minimum(1, t / .0015) * v


def pluck(m, d=.45, bright=.6):
    f = hz(m); n = int(d * SR); P = max(2, int(SR / f))
    exc = np.zeros(n); exc[:P] = lp(rng.standard_normal(P), 1500 + 5000 * bright)
    g = .994
    a = np.zeros(P + 2); a[0] = 1; a[P] = -g / 2; a[P + 1] = -g / 2
    y = lfilter([1.0], a, exc)
    y = y / (np.max(np.abs(y)) + 1e-9)
    return y * np.exp(-np.arange(n) / (SR * d * .35))


def kick(v=1.0):
    t = tt(.3)
    ph = 2 * np.pi * np.cumsum(48 + 110 * np.exp(-t / .03)) / SR
    return (np.sin(ph) * np.exp(-t / .13) + .12 * hp(rng.standard_normal(len(t)), 2500) * np.exp(-t / .002)) * v


def clap(v=1.0):
    t = tt(.2); n = bp(rng.standard_normal(len(t)), 1000, 5500)
    env = sum(np.exp(-np.maximum(0, t - k * .008) / .006) * (t >= k * .008) for k in range(3)) * .5 + np.exp(-t / .06) * .55
    return n * env * v


def shaker(v=1.0):
    t = tt(.07)
    return hp(rng.standard_normal(len(t)), 6000) * (np.minimum(1, t / .012) * np.exp(-t / .02)) * v


def bass(m, d):
    t = tt(d); f = hz(m)
    s = np.sin(2 * np.pi * f * t) + .25 * np.sin(4 * np.pi * f * t) + lp(saw(f, t), 500) * .25
    env = np.minimum(1, t / .004) * np.exp(-t / (d * .9)) * np.clip((d - t) / .02, 0, 1)
    return s * env


def pad(ms, d, cut=1800):
    t = tt(d)
    s = sum(saw(hz(m) * (1 + c), t, r) for m in ms for c, r in ((-.004, .1), (.0, .5), (.005, .8))) / (3 * len(ms))
    env = np.minimum(1, t / .15) * np.minimum(1, (d - t) / .2)
    return lp(s, cut) * env


def bell(m, d=1.0, v=1.0):
    t = tt(d); f = hz(m)
    mod = np.sin(2 * np.pi * f * 3.5 * t) * 1.6 * np.exp(-t / .1)
    return np.sin(2 * np.pi * f * t + mod) * np.exp(-t / (d * .35)) * np.minimum(1, t / .002) * v


def noise_sweep(d, f0, f1, v=1.0, q=.35):
    t = tt(d); n = rng.standard_normal(len(t))
    cen = f0 * (f1 / f0) ** (t / d)
    out = np.zeros_like(n)
    for k in range(10):
        a = 150 * 1.6 ** k; b = a * 1.6
        w = np.exp(-((np.log(cen) - np.log((a + b) / 2)) ** 2) / q)
        out += bp(n, a, b) * w
    return out * v


def blip(f0, f1, d=.09, v=1.0):
    t = tt(d); ph = 2 * np.pi * np.cumsum(f0 * (f1 / f0) ** (t / d)) / SR
    return np.sin(ph) * np.exp(-t / (d * .3)) * np.minimum(1, t / .001) * v


def thump(v=1.0):
    t = tt(.5)
    ph = 2 * np.pi * np.cumsum(40 + 70 * np.exp(-t / .05)) / SR
    return np.sin(ph) * np.exp(-t / .2) * v


def click(v=1.0, f=2200):
    t = tt(.03)
    return (bp(rng.standard_normal(len(t)), 1800, 7500) * np.exp(-t / .0025) + np.sin(2 * np.pi * f * t) * np.exp(-t / .004) * .5) * v


def cio(u):
    u = np.clip(u, 0, 1); return np.where(u < .5, 4 * u ** 3, 1 - (-2 * u + 2) ** 3 / 2)


def zipper(dur, teeth=120, eased=True):
    """a real zipper: one click per tooth, the tooth rate follows the slider's (ease-in-out) speed, plus friction noise"""
    n = int(dur * SR) + int(.05 * SR); out = np.zeros(n)
    tg = np.linspace(0, 1, 4000); pg = cio(tg) if eased else tg
    for k in range(1, teeth):
        tk = np.interp(k / teeth, pg, tg) * dur
        sp = np.interp(tk / dur, tg[1:], np.diff(pg) / np.diff(tg))
        c = click(.35 + .65 * min(1, sp / 1.5), 1900 + 500 * rng.random())
        i = int(tk * SR); out[i:i + len(c)] += c[:n - i]
    t = np.arange(n) / SR
    speed = np.interp(np.clip(t / dur, 0, 1), tg[1:], np.diff(pg) / np.diff(tg)) / 1.5
    out += bp(rng.standard_normal(n), 1400, 5200) * np.clip(speed, 0, 1) * .25
    return out


# ------------------------------------------------------------------ timeline (from the film)
cut = {k: fr(v) for k, v in CUT.items()}
ev = {}
for f, kind, v in SFX: ev.setdefault(kind, []).append((fr(f), v))
T_SNAP = ev["snap"][0][0]; T_LAND = ev["land"][0][0]; T_SHH = ev["shh"][0][0]; T_RIDE = ev["zip"][0][0]; T_RDUR = ev["zip"][0][1]
T_CLACK = ev["clack"][0][0]; T_BRAND = cut["brand"]; T_END = cut["end"]

PROG = [(41, [65, 69, 72]), (36, [64, 67, 72]), (38, [62, 65, 69]), (34, [62, 65, 70])]   # F C Dm Bb
HOOK = [[72, None, 74, 72, 69, None, 67, 69], [72, None, 77, None, 76, 74, 72, None],
        [69, 72, 74, None, 72, 69, 67, None], [65, None, 67, 69, 72, None, None, None],
        [77, None, 76, 74, 72, None, 74, 76], [79, None, 77, None, 76, 74, 72, None],
        [74, 76, 77, None, 76, 74, 72, None], [72, None, None, None, None, None, None, None]]

# 1. curious intro: muted plucks on a two-note figure, light ticks
for k in range(int(T_SNAP / E) + 1):
    t = .1 + k * E
    if t > T_SNAP - .02: break
    m_add(t, pluck([65, 72, 69, 72][k % 4], .3, .35), .34, (k % 2 - .5) * .4)
    if k % 2: m_add(t, shaker(.6), .06, .3)
# 2. the trail snaps: thump + D-minor suspense, soft kick on the beat, plucks get busier
m_add(T_SNAP, thump(), .7); m_add(T_SNAP, pad([62, 65, 69], T_LAND - T_SNAP + .3, 1200), .18)
b = 0; t = T_SNAP
while t < T_LAND - .01:
    m_add(t, kick(.6), .45); duck(t, .3)
    m_add(t + E, pluck([74, 69][b % 2], .3, .4), .16, .3)
    m_add(t, bass(38, B * .8), .32)
    t += B; b += 1
# 3. Zip lands: marimba lift over Bb → C, bouncy until the shush
t = T_LAND; k = 0
lift = [70, 72, 74, 77, 74, 72, 70, 74, 76, 79, 76, 72, 74, 77, 79, 81]
while t < T_SHH - .02:
    m_add(t, marimba(lift[k % len(lift)], .4), .3, (k % 2 - .5) * .5)
    if k % 2 == 0: m_add(t, kick(.5), .35); m_add(t, bass(34 if (t - T_LAND) < BAR / 2 else 36, E * 1.6), .3)
    t += E; k += 1
m_add(T_LAND, pad([62, 65, 70], T_SHH - T_LAND, 1600), .14)
# 4. "shh…": the music stops dead until the clack; only a very low held note under the zipper
i0, i1 = int((T_SHH + .02) * SR), int((T_CLACK) * SR)
MUTE[i0:i1] = 0; MUTE[i0 - int(.06 * SR):i0] = np.linspace(1, 0, int(.06 * SR))
add(T_RIDE - .2, pad([53, 60], T_RDUR + .2, 700) * np.linspace(0, 1, len(tt(T_RDUR + .2))) ** 1.5, .2)
add(T_RIDE, noise_sweep(T_RDUR, 300, 5000, 1.0) * np.linspace(0, 1, len(tt(T_RDUR))) ** 2, .05)
for i, m in enumerate([72, 74, 77, 79, 81, 84]): m_add(T_CLACK + .15 + i * S16 * .9, marimba(m, .3), .2 + .02 * i, (i - 2.5) * .15)

MINOR = [(38, [62, 65, 69]), (34, [62, 65, 70]), (36, [60, 64, 67]), (33, [57, 61, 64])]   # Dm Bb C A


def groove(t0, t1, hook_from=0, g=1.0, hook=True, prog=PROG, clapon=True, hook_g=1.0, hook_skip=0, arps=False):
    nb = int(round((t1 - t0) / B))
    for b in range(nb):
        tb = t0 + b * B
        bar = b // 4
        root, tones = prog[bar % 4]
        m_add(tb, kick(1), .62 * g); duck(tb, .45)
        if clapon and b % 2 == 1: m_add(tb, clap(), .34 * g, -.1)
        for s in range(4): m_add(tb + s * S16, shaker(.9 if s == 2 else .5), .1 * g, .3)
        for e in range(2): m_add(tb + e * E, bass(root + (12 if e else 0), E * .85), .34 * g)
        if b % 4 == 0: add(tb, pad(tones, min(BAR, t1 - tb), 2000), .16 * g, bus=PADBUS)
        if b % 4 == 3: m_add(tb + E, pluck(tones[2] + 12, .25, .6), .1, .4)
        if arps:
            for s in range(4): m_add(tb + s * S16, pluck(tones[s % 3] + 12 + (12 if s == 3 else 0), .22, .5), .07 * g, (s - 1.5) * .25)
    if hook:
        bar = hook_from; t = t0; phrase = 0
        while t < t1 - 1e-6:
            if hook_skip and (phrase // 8) % 2 == 1:
                t += BAR; bar += 1; phrase += 1; continue
            notes = HOOK[bar % len(HOOK)]
            k = 0
            while k < 8:
                if notes[k] is None: k += 1; continue
                j = k + 1
                while j < 8 and notes[j] is None: j += 1
                tk = t + k * E
                if tk >= t1: break
                m_add(tk, marimba(notes[k], min(.7, (j - k) * E + .2)), .3 * g * hook_g, .08)
                m_add(tk, marimba(notes[k] - 12, .3), .08 * g * hook_g, -.3)
                k = j
            t += BAR; bar += 1; phrase += 1


def tense(t0, t1, g=1.0, prog=MINOR):
    """half-time minor bed: kick on 1 and 3, low pluck figure, pad, ticking shaker"""
    nb = int(round((t1 - t0) / B))
    for b in range(nb):
        tb = t0 + b * B; root, tones = prog[(b // 4) % 4]
        if b % 2 == 0: m_add(tb, kick(.8), .5 * g); duck(tb, .35)
        if b % 4 == 2: m_add(tb, clap(.6), .16 * g, -.1)
        m_add(tb, bass(root, B * .9), .3 * g)
        for e in range(2): m_add(tb + e * E, pluck(tones[(b + e) % 3] + 12, .28, .35), .12 * g, (e - .5) * .5)
        m_add(tb + E, shaker(.7), .07 * g, .3)
        if b % 4 == 0: add(tb, pad(tones, min(BAR, t1 - tb), 1400), .17 * g, bus=PADBUS)


def breakdown(t0, t1, g=1.0):
    nb = int(round((t1 - t0) / B))
    for b in range(nb):
        tb = t0 + b * B; root, tones = PROG[(b // 4) % 4]
        if b % 4 == 0: add(tb, pad(tones, min(BAR, t1 - tb), 1600), .2 * g, bus=PADBUS); m_add(tb, bass(root, BAR * .9), .22 * g)
        for e in range(2): m_add(tb + e * E, pluck(tones[(b * 2 + e) % 3] + 24, .3, .55), .09 * g, (e - .5) * .6)
        if b % 2 == 1: m_add(tb, kick(.6), .3 * g)


C_ = {k: cut[k] for k in cut}
groove(T_BRAND, C_["problem"], 0, .9, hook=False)
for k in range(4): m_add(T_BRAND + k * B, marimba([72, 77, 81, 84][k], .5), .22, (k - 1.5) * .3)
tense(C_["problem"], C_["solution"], .9)
groove(C_["solution"], C_["promise"], 0, .85, hook_g=.8)
groove(C_["promise"], C_["demo"], 4, 1.05)
groove(C_["demo"], C_["evidence"], 0, .72, hook_g=.7, hook_skip=1, arps=False)
breakdown(C_["evidence"], C_["arch"], .9)
groove(C_["arch"], C_["threat"], 0, .7, hook=False, arps=True)
tense(C_["threat"], C_["tracks"], .8)
groove(C_["tracks"], C_["next"], 4, 1.0)
groove(C_["next"], T_END - B, 0, 1.05, hook_g=1.0)
for k in range(4): m_add(T_END - B + k * S16, marimba([77, 79, 81, 84][k], .25), .2)
# end card: final chord + bells, ring-out
add(T_END, pad([65, 69, 72, 76, 79], DUR - T_END, 2400), .3, bus=PADBUS)
m_add(T_END, bass(41, DUR - T_END - .2), .45); m_add(T_END, kick(1.2), .6)
for i, m in enumerate([84, 88, 91, 96]): m_add(T_END + .05 + i * .08, bell(m, 1.8), .1, (i - 1.5) * .3)
for i, m in enumerate([72, 77, 81, 84, 89]): m_add(T_END + .4 + i * E * .5, marimba(m, .6), .18, (i - 2) * .2)

# ------------------------------------------------------------------ film sound events
for f, kind, v in SFX:
    tm = fr(f)
    if kind == "whoosh": d = .35; add(tm - .1, noise_sweep(d, 600, 5000) * np.sin(np.pi * tt(d) / d) ** 2, .12 * v, .2)
    elif kind == "rise": d = .4; add(tm - .02, noise_sweep(d, 300, 2500) * np.sin(np.pi * tt(d) / d) ** 2, .14 * v, -.1)
    elif kind == "swipe": d = .22; add(tm - .03, noise_sweep(d, 1500, 5000) * np.sin(np.pi * tt(d) / d) ** 2, .07 * v, .35)
    elif kind == "tap": add(tm, click(1, 1500), .3 * v, .25); add(tm, blip(900, 700, .05), .12 * v, .25)
    elif kind == "dot": add(tm, blip(700 + 700 * v, 900 + 900 * v, .07), .085, -.6 + 1.2 * v)
    elif kind == "snap": add(tm, click(1.4, 1200), .5); add(tm, blip(1800, 600, .12), .18)
    elif kind == "pop": add(tm, blip(380 * v + 300, 1300 * v + 500, .1), .22, .2)
    elif kind == "word": add(tm, marimba(84, .2), .05 * v)
    elif kind == "fall": d = .3; add(tm, blip(1800, 500, d) * np.minimum(1, tt(d) / .1), .12 * v)
    elif kind == "land":
        t = tt(.4); ph = 2 * np.pi * np.cumsum(120 + 160 * np.sin(np.pi * np.clip(t / .25, 0, 1)) * np.exp(-t / .12)) / SR
        add(tm, np.sin(ph) * np.exp(-t / .15), .4 * v); add(tm, thump(.8), .35)
    elif kind == "blink": add(tm, blip(2400, 2600, .03), .05 * v, .2)
    elif kind == "shh":
        d = .75; t = tt(d); n = bp(rng.standard_normal(len(t)), 2600, 7800, 3) + .35 * bp(rng.standard_normal(len(t)), 1400, 2400)
        env = np.minimum(1, t / .12) * np.clip((d - t) / .35, 0, 1)
        add(tm + .02, n * env, .32 * v, -.15)
    elif kind == "hop": add(tm, blip(300, 900, .14), .16 * v, -.1)
    elif kind == "tick2": add(tm, click(1, 2600), .3 * v)
    elif kind == "zip": add(tm, zipper(v, int(110 * v / 1.8)), .6, .05)
    elif kind == "zipfast": add(tm, zipper(v, 46), .24, -.1)
    elif kind == "poof": d = .2; add(tm, noise_sweep(d, 4000, 1200) * np.exp(-tt(d) / .06), .1 * v, .4); add(tm, blip(600, 300, .1), .08 * v)
    elif kind == "clack": add(tm, click(1.6, 1400), .5 * v); add(tm, thump(.6), .25 * v)
    elif kind == "ding": add(tm, bell(84, 1.2), .16 * v, .2); add(tm + .08, bell(91, 1.2), .12 * v, .3)
    elif kind == "hit": add(tm, thump(1.2), .5 * v); add(tm, kick(1.2), .5 * v); duck(tm, .6, .3)
    elif kind == "final": add(tm, thump(1.2), .4 * v)
    elif kind == "thud": add(tm, thump(1.3), .55 * v); add(tm, kick(1.1), .35 * v); duck(tm, .5, .3)
    elif kind == "chime":
        for i, m in enumerate([77, 81, 84]): add(tm + i * .11, bell(m, .8), .1 * v, (i - 1) * .3)
    elif kind == "sparkle":
        for i, m in enumerate([89, 93, 96, 101]): add(tm + i * .05, bell(m, .9), .06 * v, (i - 1.5) * .3)
    elif kind == "bagpop": add(tm, blip(400, 1400, .12), .2 * v); add(tm + .1, bell(88, .7), .08 * v)
    elif kind == "cash":
        for i in range(7): add(tm + i * .045 + rng.random() * .02, bell(91 + (i % 3) * 3, .4), .05 * v, (rng.random() - .5))
        add(tm, bell(84, 1.0), .1 * v)

# ------------------------------------------------------------------ mix, room, master
PADBUS *= DUCK
mix0 = L + (MUS + PADBUS) * MUTE


def ir(d, pre, damp):
    t = tt(d); out = []
    for c in range(2):
        n = rng.standard_normal(len(t)) * np.exp(-t / (d / 6)); n = lp(n, damp); n[: int(pre * SR / 1000)] = 0
        out.append(n / np.sqrt(np.sum(n ** 2)))
    return out


irr = ir(1.2, 12, 6500)
wet = np.stack([fftconvolve(mix0[c], irr[c])[:N] for c in range(2)]) * 0.11
mix = np.stack([hp((mix0 + wet)[c], 30, 4) for c in range(2)])
fo = int(1.2 * SR); mix[:, -fo:] *= np.linspace(1, 0, fo) ** 2
fi = int(0.005 * SR); mix[:, :fi] *= np.linspace(0, 1, fi)


def kweight(x):
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]
    return lfilter(b2, a2, lfilter(b1, a1, x))


def lufs(x):
    y = np.stack([kweight(c) for c in x])
    blk, hop = int(0.4 * SR), int(0.1 * SR)
    ms = np.array([np.sum(np.mean(y[:, i:i + blk] ** 2, axis=1)) for i in range(0, y.shape[1] - blk + 1, hop)])
    lk = -0.691 + 10 * np.log10(ms + 1e-20)
    g = ms[lk > -70]
    rel = -0.691 + 10 * np.log10(g.mean()) - 10
    return -0.691 + 10 * np.log10(ms[(lk > -70) & (lk > rel)].mean())


def limit(x, ceil_db=-3.0, look=0.0025, rel=0.06):
    c = 10 ** (ceil_db / 20); k = 0.7 * c
    ax = np.abs(x)
    x = np.where(ax < k, x, np.sign(x) * (k + (1.25 * c - k) * np.tanh((ax - k) / (1.25 * c - k))))
    pk = np.max(np.abs(x), axis=0)
    need = np.minimum(1.0, c / np.maximum(pk, 1e-9))
    la = int(look * SR)
    g = minimum_filter1d(need, size=2 * la + 1, mode="nearest")
    a = np.exp(-1 / (rel * SR))
    out = np.empty_like(g); z = 1.0
    for i in range(len(g)):
        z = g[i] if g[i] < z else a * z + (1 - a) * g[i]
        out[i] = z
    out = np.convolve(out, np.ones(la) / la, mode="same")
    return x * out


def truepeak(x): return max(np.max(np.abs(resample_poly(c, 4, 1))) for c in x)


target = -16.0
gain = 10 ** ((target - lufs(mix)) / 20)
for it in range(8):
    y = limit(mix * gain)
    lv = lufs(y)
    if abs(lv - target) < 0.08: break
    gain *= 10 ** ((target - lv) / 20)
tpk = truepeak(y)
if tpk > 10 ** (-1.6 / 20): y *= 10 ** (-1.6 / 20) / tpk
print(f"LUFS {lufs(y):.2f}  true peak {20 * np.log10(truepeak(y)):.2f} dBTP  ({len(SFX)} sfx events)")
wavfile.write(os.path.join(HERE, "soundtrack.wav"), SR, (np.clip(y.T, -1, 1) * 32767).astype(np.int16))
print("wrote soundtrack.wav", round(DUR, 3), "s")
