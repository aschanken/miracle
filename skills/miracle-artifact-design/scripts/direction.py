#!/usr/bin/env python3
"""Deal design directions so that pages do not repeat, write their tokens, and check them.

  direction.py deal --subject "our allotment harvest this year" --kind report --avoid swiss,terminal
        Three clearly different, coherent directions for this page. Same input, same answer;
        change --seed for another hand.
  direction.py tokens --code <code from deal> --out <work>/style.css
        Write the :root token block for that direction (colours checked, type scale, font stacks).
  direction.py check <work>/style.css
        Read the tokens from a CSS or HTML file. Report contrast and colour-vision failures
        with the exact pair, the measured value and a colour that would pass.
  direction.py lint <work>/index.html <work>/style.css
        Look for CSS that fails in Firefox or iPhone Safari, and for the tells of default design.
  direction.py worlds            every world this tool can deal, one line each
  direction.py show <world>      everything about one world
  direction.py selftest          check the data files against each other

Page kinds: report, dashboard, tool, explainer, guide, comparison, fun, answer.
Colour is computed in OKLCH. Standard library only.
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORLDS = HERE / "worlds.json"
FACES = HERE / "typefaces.json"

KINDS = {
    "report": "margin columns rail poster ledger plate board",
    "dashboard": "console board mosaic rail ledger",
    "tool": "stage stub tape rail console steps",
    "explainer": "steps plate margin columns stage",
    "guide": "strip steps stub mosaic plate margin",
    "comparison": "faceoff board ledger columns",
    "fun": "mosaic poster stage strip steps faceoff",
    "answer": "poster stage tape stub faceoff",
}
KIND_ALIASES = {"calculator": "tool", "itinerary": "guide", "family": "fun", "game": "fun", "essay": "report",
                "digest": "report", "status": "dashboard", "howto": "explainer", "how-to": "explainer",
                "compare": "comparison", "big-answer": "answer", "number": "answer"}

LAYOUTS = {
    "margin": "A reading column of 60 to 68 characters with a narrow notes column beside it (about 3:1). Notes, small figures and labels sit in the margin level with the line they belong to. On a phone the notes drop inline, indented.",
    "ledger": "The page is one ruled table. Every row shares one baseline grid; labels left, figures right-aligned in tabular numerals. Section heads are rows too. Totals close each block.",
    "columns": "Two or three newspaper columns under a full-width headline, hairlines between. The lead spans two columns. One column on a phone.",
    "rail": "A fixed left rail a quarter to a third wide holds the title, the one key figure and the navigation, and stays put while the right side scrolls. On a phone the rail becomes a short top block.",
    "poster": "The first screen is a poster: one element (a number, a word, a figure) takes 50 to 70 percent of it, cropped or run to the edge. Supporting bands stack below, each full width.",
    "plate": "One large figure is the page. Numbered callouts point into it and a key lists them. Text sits in a narrow block beside or under the figure.",
    "board": "A dense aligned table is the hero, full width, with fixed-width slots per column and one highlighted row. Summary figures sit in a single strip above it.",
    "stub": "One horizontal panel split about 3:1 by a tear line: the main part holds the content, the stub repeats the two or three facts that matter. Stacks on a phone, stub last.",
    "tape": "One narrow centred column (34 to 44 characters) on a contrasting ground, read top to bottom like a strip of paper. Controls sit outside the tape.",
    "steps": "Big numbered stages down the page. The numeral hangs in the left margin at three to five times body size; each stage has one heading, one visual, a few lines.",
    "faceoff": "Two halves side by side from top to bottom, one per option, mirrored about a centre line that carries the shared labels. The verdict spans both. Stacks with a sticky label on a phone.",
    "console": "A fixed panel that fits one screen on a desk without scrolling: one large instrument, several small ones, on a grid of unequal cells (for example 2fr 1fr 1fr). Scrolls as one column on a phone.",
    "mosaic": "An uneven grid of tiles: one tile spans 2 by 2, two span 2 by 1, the rest are single. Tiles differ in size because their content differs in weight. Two columns on a phone, the big tile full width.",
    "stage": "One object sits in the centre of the first screen with space around it; controls or facts orbit it in two small groups, left and right, or under it on a phone.",
    "strip": "A horizontal band of panels in sequence (days, stops, frames) that scrolls sideways with scroll-snap on a phone and shows whole on a desk. A thin overview line above it shows where you are.",
}
TEXTURES = {
    "clean": "No texture. Flat grounds; the type and the spacing carry the page.",
    "ruled": "Ruled lines: a repeating-linear-gradient line every line-height of text, at line-colour strength, that the text baselines sit on.",
    "graph": "Graph paper: two crossed linear-gradients, 1px lines at 35 percent of the line colour, 8px minor and 40px major squares.",
    "dots": "Dot grid: a radial-gradient dot of 1.2px every 16px at 50 percent of the line colour.",
    "grain": "Paper grain: one inline SVG feTurbulence noise layer at 6 to 10 percent opacity, mix-blend-mode multiply on light grounds, soft-light on dark.",
    "halftone": "Halftone: a radial-gradient dot pattern (6px pitch) in the accent colour, masked to fade across one block of colour. Used on one area.",
    "stripes": "Stripes: a repeating-linear-gradient band, 45 degrees or horizontal, in two palette colours, used as one border or one band.",
    "contours": "Contour lines: an inline SVG of five to eight nested wavy closed paths, 1px stroke in the line colour, behind the header only.",
    "perforation": "Perforation: a row of half-circle bites along one edge made with a repeating radial-gradient mask (with the -webkit- prefix), or a dashed tear line with two notches.",
    "misregister": "Misregistration: display type or flat shapes carry a 2 to 3px offset copy in the second ink (text-shadow or a shifted pseudo-element). Never on body text.",
    "scanlines": "Scanlines: a repeating-linear-gradient of 1px lines every 3px at 6 percent black over the panel, pointer-events none.",
    "stamp": "Stamp: one ring-bordered word, rotated 6 to 12 degrees, in the accent colour at 85 percent opacity with a rough mask.",
    "sunburst": "Sunburst: a repeating-conic-gradient fan from a point below the title, two tones of the ground 4 percent apart in lightness.",
    "stars": "Star field: 40 to 60 small circles in one inline SVG, three sizes, placed by hand or by a seeded script, never animated all at once.",
    "cutpaper": "Cut paper: panels with a slightly irregular clip-path polygon edge and a hard 1px shadow, rotated 1 to 3 degrees.",
}
MOTIONS = {
    "still": "No animation on load. Motion is only feedback: hover, focus and press states that change within 120ms.",
    "settle": "One entrance: the main blocks rise 12px and fade in over 420ms, staggered 60ms, once. Nothing moves after that.",
    "count": "The key numbers count up from zero over 700ms with an ease-out, once, then stay still. Everything else is static.",
    "flap": "Split-flap: the digits of the one live number flip (rotateX from 90deg to 0, 180ms each, staggered 40ms) on load and on change.",
    "draw": "Lines draw themselves once: SVG strokes animate stroke-dashoffset over 900ms, then labels fade in.",
    "tick": "Stepped motion: needles, cursors and bars move in discrete steps (steps() timing), like an instrument or an old screen.",
    "bounce": "Springy feedback: tiles and buttons scale to 1.04 and settle with an overshoot curve (cubic-bezier(.34,1.56,.64,1)) on hover and press.",
    "slide": "The strip slides: scroll-snap between panels, and the overview marker follows. No other motion.",
}
SCALES = {  # ratio, hero clamp, h1 clamp
    "quiet": (1.2, "clamp(2.25rem, 5.5vw, 3.75rem)", "clamp(1.9rem, 4vw, 2.6rem)"),
    "firm": (1.25, "clamp(2.75rem, 8vw, 5.5rem)", "clamp(2rem, 5vw, 3.1rem)"),
    "loud": (1.333, "clamp(3.25rem, 13vw, 9.5rem)", "clamp(2.2rem, 6vw, 3.8rem)"),
}
VOLUME = {"quiet": 0.095, "mid": 0.14, "loud": 0.185}
DARK = {"night", "field", "phosphor"}
GROUND_WORD = {"paper": "tinted paper, light", "stock": "coloured stock, light", "spot": "near-white with one spot ink",
               "duotone": "two inks on paper, light", "pastel": "soft coloured ground, light", "night": "dark",
               "field": "deep colour field, dark", "phosphor": "dark with coloured text"}
GROUND_CLASS = {"paper": "light", "spot": "light", "duotone": "light", "pastel": "light", "stock": "stock",
                "night": "dark", "phosphor": "dark", "field": "field"}
REQUIRED = ["paper", "card", "ink", "muted", "line", "accent", "on-accent", "accent-2", "good", "warn", "bad",
            "s1", "s2", "s3", "s4", "s5", "s6"]


class Fail(Exception):
    """A problem the caller can act on, as one sentence."""


# ── colour ──────────────────────────────────────────────────────────────────
def _lin(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _gam(c: float) -> float:
    return 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1 / 2.4)) - 0.055


def hex_to_rgb(h: str) -> tuple[float, float, float]:
    h = h.strip().lstrip("#")
    if len(h) in (3, 4):
        h = "".join(ch * 2 for ch in h[:3])
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]


def rgb_to_hex(rgb) -> str:
    return "#" + "".join(f"{max(0, min(255, round(c * 255))):02x}" for c in rgb)


def lin_to_oklab(r: float, g: float, b: float) -> tuple[float, float, float]:
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_, m_, s_ = (math.copysign(abs(v) ** (1 / 3), v) for v in (l, m, s))
    return (0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
            1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
            0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_)


def oklab_to_lin(L: float, a: float, b: float) -> tuple[float, float, float]:
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    return (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)


def rgb_to_oklch(rgb) -> tuple[float, float, float]:
    L, a, b = lin_to_oklab(*(_lin(c) for c in rgb))
    return L, math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360


def oklch_to_rgb(L: float, C: float, h: float) -> tuple[float, float, float]:
    """sRGB for an OKLCH colour. Out-of-gamut colours keep L and h and lose chroma."""
    L = max(0.0, min(1.0, L))
    lo, hi = 0.0, max(C, 0.0)
    out = None
    for i in range(18):
        c = hi if i == 0 else (lo + hi) / 2
        r, g, b = oklab_to_lin(L, c * math.cos(math.radians(h)), c * math.sin(math.radians(h)))
        ok = all(-0.0005 <= v <= 1.0005 for v in (r, g, b))
        if ok:
            out = (r, g, b)
            if i == 0:
                break
            lo = c
        else:
            hi = c
    if out is None:
        out = oklab_to_lin(L, 0, 0)
    return tuple(max(0.0, min(1.0, _gam(max(0.0, v)))) for v in out)  # type: ignore[return-value]


def hx(L: float, C: float, h: float) -> str:
    return rgb_to_hex(oklch_to_rgb(L, C, h))


def luminance(rgb) -> float:
    r, g, b = (_lin(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: str, b: str) -> float:
    la, lb = luminance(hex_to_rgb(a)), luminance(hex_to_rgb(b))
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


# Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear RGB.
CVD = {
    "protan": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    "deutan": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    "tritan": ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}


def lab_under(hexc: str, kind: str | None) -> tuple[float, float, float]:
    lin = [_lin(c) for c in hex_to_rgb(hexc)]
    if kind:
        m = CVD[kind]
        lin = [max(0.0, min(1.0, sum(m[i][j] * lin[j] for j in range(3)))) for i in range(3)]
    return lin_to_oklab(*lin)


def dist(a: str, b: str, kind: str | None = None) -> float:
    return math.dist(lab_under(a, kind), lab_under(b, kind))


def worst_dist(a: str, b: str) -> tuple[float, str]:
    """Smallest OKLab distance between two colours across normal, protan and deutan vision."""
    return min((dist(a, b, k), k or "normal") for k in (None, "protan", "deutan"))


SEP_FAIL = 0.075   # adjacent series colours closer than this are hard to tell apart as chart marks
SEP_NOTE = 0.11


def fit_L(L: float, C: float, h: float, grounds: list[str], target: float, toward: int) -> tuple[float, str]:
    """Move L in the given direction (-1 darker, +1 lighter) until the colour reaches target on every ground."""
    best = hx(L, C, h)
    for _ in range(140):
        if min(contrast(best, g) for g in grounds) >= target:
            return L, best
        L += 0.005 * toward
        if L <= 0.02 or L >= 0.995:
            break
        best = hx(L, C, h)
    return L, best


# ── a small seeded generator (the same on every Python and every machine) ───
class Rng:
    def __init__(self, seed: str):
        h = 2166136261
        for ch in seed.encode("utf-8"):
            h = ((h ^ ch) * 16777619) & 0xFFFFFFFF
        self.s = h or 0x9E3779B9

    def next(self) -> float:
        s = self.s
        s ^= (s << 13) & 0xFFFFFFFF
        s ^= s >> 17
        s ^= (s << 5) & 0xFFFFFFFF
        self.s = s
        return s / 0x100000000

    def pick(self, seq):
        return seq[int(self.next() * len(seq)) % len(seq)]

    def between(self, a: float, b: float) -> float:
        return a + (b - a) * self.next()


# ── data ────────────────────────────────────────────────────────────────────
def load() -> tuple[list[dict], dict, dict]:
    try:
        worlds = json.loads(WORLDS.read_text(encoding="utf-8"))["worlds"]
        faces = json.loads(FACES.read_text(encoding="utf-8"))
    except (OSError, ValueError, KeyError) as e:
        raise Fail(f"cannot read the data files beside this script: {e}")
    fam = {f["id"]: f for f in faces["families"]}
    pair = {p["id"]: p for p in faces["pairings"]}
    return worlds, fam, pair


def fallback_stack(cls: str) -> str:
    sys.path.insert(0, str(HERE))
    try:
        import fonts  # the sibling script holds the system stacks
        return fonts.FALLBACK.get(cls, fonts.FALLBACK["grotesque"])
    except Exception:
        return "system-ui, sans-serif"
    finally:
        sys.path.pop(0)


# ── palette ─────────────────────────────────────────────────────────────────
def make_palette(preset: dict, rng: Rng) -> dict[str, str]:
    st = preset["strategy"]
    dark = st in DARK
    ph = (preset["paper_h"] + rng.between(-4, 4)) % 360
    ah = (preset["accent_h"] + rng.between(-6, 6)) % 360
    a2h = (preset["accent2_h"] + rng.between(-6, 6)) % 360
    vol = VOLUME[preset["volume"]]
    base = {
        "paper": (0.965, 0.017), "stock": (0.905, 0.05), "spot": (0.965, 0.008), "duotone": (0.955, 0.022),
        "pastel": (0.955, 0.035), "night": (0.19, 0.025), "field": (0.34, 0.085), "phosphor": (0.17, 0.02),
    }[st]
    pL = preset.get("paper_L", base[0])
    pC = preset.get("paper_C", base[1])
    t: dict[str, str] = {}
    t["paper"] = hx(pL, pC, ph)
    if dark:
        t["card"] = hx(pL + 0.055, pC + 0.006, ph)
    elif st in ("stock", "pastel"):
        t["card"] = hx(min(0.985, pL + 0.045), pC * 0.55, ph)
    else:
        t["card"] = hx(pL - 0.035, pC + 0.008, ph)
    grounds = [t["paper"], t["card"]]
    toward = 1 if dark else -1

    if dark:
        ink = (0.90, 0.11, ah) if st == "phosphor" else (0.94, 0.022, 90 if st == "field" else ph)
        muted = (0.76, 0.06, ah) if st == "phosphor" else (0.76, 0.03, ph)
        line = (pL + 0.17, pC + 0.01, ph)
    else:
        ink = (0.25, 0.07, a2h) if st == "duotone" else (0.16, 0.008, ph) if st == "spot" else (0.21, 0.028, ph)
        muted = (0.45, 0.03, a2h if st == "duotone" else ph)
        line = (pL - 0.15, pC + 0.012, ph)
    t["ink"] = fit_L(*ink, grounds, 9.0 if not dark else 8.0, toward)[1]
    t["muted"] = fit_L(*muted, grounds, 4.6, toward)[1]
    t["line"] = hx(*line)

    # A yellow accent on a light ground cannot reach 3:1 and stay yellow: it becomes a fill.
    fill = (not dark) and 68 <= ah <= 118 and preset["volume"] == "loud"
    if fill:
        t["accent"] = hx(0.88, 0.17, ah)
        t["on-accent"] = t["ink"]
    else:
        yellow = 68 <= ah <= 118
        aL, acc = fit_L(0.80 if dark else 0.72 if yellow else 0.53, vol, ah, grounds, 3.05 if yellow else 4.5, toward)
        light_on, dark_on = hx(0.985, 0.012, ph), hx(0.17, 0.03, ah)
        on = light_on if contrast(light_on, acc) >= contrast(dark_on, acc) else dark_on
        if contrast(on, acc) < 4.5:
            aL, acc = fit_L(aL, vol, ah, [on], 4.5, -1 if on == light_on else 1)
        t["accent"], t["on-accent"] = acc, on
    t["accent-2"] = fit_L(0.82 if dark else 0.50, vol * 0.9, a2h, grounds, 3.05, toward)[1]

    for name, h, c, L in (("good", 150, 0.13, 0.50), ("warn", 72, 0.125, 0.56), ("bad", 27, 0.175, 0.52)):
        if dark:
            L, c = {"good": (0.80, 0.15), "warn": (0.84, 0.14), "bad": (0.72, 0.165)}[name]
        t[name] = fit_L(L, c, h, grounds, 3.05, toward)[1]

    for i, c in enumerate(make_series(t, ah, vol, dark), 1):
        t[f"s{i}"] = c
    t["_fill_accent"] = "1" if fill else ""
    return t


def make_series(t: dict[str, str], ah: float, vol: float, dark: bool) -> list[str]:
    """Six categorical colours: each 3:1 on both grounds, chosen one by one to stay far from those before it."""
    grounds = [t["paper"], t["card"]]
    levels = (0.66, 0.76, 0.86, 0.93) if dark else (0.64, 0.55, 0.46, 0.37)
    chroma = max(0.11, min(0.17, vol + 0.01))
    cands: list[str] = []
    for k in range(18):
        hue = (ah + k * 20) % 360
        muddy = (not dark) and 55 <= hue <= 125   # a dark yellow is mud: allow only its lightest passing level
        for L in levels:
            c = hx(L, chroma, hue)
            if min(contrast(c, g) for g in grounds) >= 3.05 and c not in cands:
                cands.append(c)
                if muddy:
                    break
    for L in levels:  # one neutral is allowed: it reads as "other" or "baseline"
        c = hx(L, 0.015, ah)
        if min(contrast(c, g) for g in grounds) >= 3.05:
            cands.append(c)
    if not cands:
        raise Fail("no series colour reaches 3:1 on this ground: the paper and card are too close to mid grey")
    first = t["accent"] if min(contrast(t["accent"], g) for g in grounds) >= 3.05 else None
    picked = [first or min(cands, key=lambda c: dist(c, t["accent"]))]
    while len(picked) < 6:
        def score(c: str) -> float:
            return min(worst_dist(c, p)[0] * (1.0 if p is picked[-1] else 1.25) for p in picked)
        picked.append(max((c for c in cands if c not in picked), key=score))
    return picked


# ── deal ────────────────────────────────────────────────────────────────────
def words_of(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 2]


def hits(world: dict, subject_words: list[str]) -> int:
    n = 0
    for sw in set(subject_words):
        for ww in world["words"]:
            if sw == ww or (len(ww) >= 4 and sw.startswith(ww)) or (len(sw) >= 5 and ww.startswith(sw)):
                n += 1
                break
    return n


def head_class(pairing: dict, fam: dict) -> str:
    return fam[pairing["head"]]["class"]


def resolve_avoid(avoid: list[str], worlds: list[dict]) -> tuple[set[str], set[str], list[str]]:
    """Worlds named outright, hub look names to keep away from, and words that matched nothing."""
    ids = {w["id"] for w in worlds}
    nears = {n for w in worlds for n in w["near"]}
    out_ids, out_near, unknown = set(), set(), []
    for raw in avoid:
        a = re.sub(r"[^a-z0-9]+", "-", raw.strip().lower()).strip("-")
        if not a:
            continue
        got = False
        for w in worlds:
            name = re.sub(r"[^a-z0-9]+", "-", w["name"].lower())
            if a == w["id"] or a in w["id"].split("-") or w["id"] in a or a in name.split("-"):
                out_ids.add(w["id"])
                got = True
        for n in nears:
            if a == n or n in a or a in n.split("-"):
                out_near.add(n)
                got = True
        if not got:
            unknown.append(raw.strip())
    return out_ids, out_near, unknown


def deal(subject: str, kind: str, avoid: list[str], seed: str, count: int) -> dict:
    worlds, fam, pair = load()
    kind = KIND_ALIASES.get(kind, kind)
    if kind not in KINDS:
        raise Fail(f'"{kind}" is not a page kind. Use one of: {", ".join(KINDS)}')
    sw = words_of(subject)
    av_ids, av_near, unknown = resolve_avoid(avoid, worlds)
    rng = Rng(f"{seed}|{subject.lower().strip()}|{kind}")
    kind_layouts = KINDS[kind].split()

    pool = []
    for w in worlds:
        if w["id"] in av_ids or kind not in w["kinds"]:
            continue
        h = hits(w, sw)
        kindfit = 1.0 - 0.15 * w["kinds"].index(kind)
        near_pen = 1.5 * len(av_near & (set(w["near"]) | {w["id"]})) + 1.0 * len(av_ids & set(w["near"]))
        pool.append({"w": w, "hits": h, "fit": 2.2 * h + kindfit - near_pen + rng.between(0, 0.45)})
    if len(pool) < count:
        raise Fail(f"only {len(pool)} world(s) left for a {kind} page after --avoid; shorten the avoid list to the last four themes")
    matched = any(p["hits"] for p in pool)

    picks: list[dict] = []
    used_ground: list[str] = []
    used_head: list[str] = []
    used_layout: list[str] = []
    for n in range(count):
        def score(p: dict) -> float:
            if n == 0:
                return p["fit"]
            w = p["w"]
            grounds = {GROUND_CLASS[x["strategy"]] for x in w["palettes"]}
            heads = {head_class(pair[x], fam) for x in w["pairings"]}
            s = 0.8 * p["fit"]
            s += 0.9 if grounds - set(used_ground) else -0.8
            s += 0.7 if heads - set(used_head) else -0.6
            for q in picks:
                if q["world"]["id"] in w["near"] or w["id"] in q["world"]["near"] or set(w["near"]) & set(q["world"]["near"]):
                    s -= 0.6
            if n == count - 1:
                s -= 0.45 * p["fit"]   # the last card is the wild card: fit matters least
            return s + rng.between(0, 0.6)
        best = max((p for p in pool if all(p["w"] is not q["world"] for q in picks)), key=score)
        w = best["w"]
        pal_opts = [i for i, x in enumerate(w["palettes"]) if GROUND_CLASS[x["strategy"]] not in used_ground] or list(range(len(w["palettes"])))
        pi = rng.pick(pal_opts)
        pr_opts = [x for x in w["pairings"] if head_class(pair[x], fam) not in used_head] or w["pairings"]
        pr = rng.pick(pr_opts)
        lay_all = [x for x in w["layouts"] if x in kind_layouts] or w["layouts"]   # the world's own order: its first layout is its most natural
        lay_opts = [x for x in lay_all if x not in used_layout] or lay_all
        lay = lay_opts[0] if rng.next() < 0.6 else rng.pick(lay_opts)
        tex = rng.pick(w["textures"])
        mot = rng.pick(w["motions"])
        if lay == "strip" and "slide" in w["motions"]:
            mot = "slide"
        elif mot == "slide":   # sliding belongs to the strip layout only
            mot = next(x for x in w["motions"] + ["still"] if x != "slide")
        di = int(rng.next() * len(w["devices"])) % len(w["devices"])
        jitter = int(rng.next() * 9000) + 1000
        code = f"{w['id']}/{pr}/p{pi + 1}/{lay}/{tex}/{mot}/d{di + 1}@{jitter}"
        used_ground.append(GROUND_CLASS[w["palettes"][pi]["strategy"]])
        used_head.append(head_class(pair[pr], fam))
        used_layout.append(lay)
        role = ("closest to the subject" if matched else "fits this kind of page") if n == 0 else "the wild card" if n == count - 1 and count > 2 else "a different angle"
        picks.append({"role": role, "code": code, "world": w, "hits": best["hits"], **expand(code, worlds, fam, pair)})
    return {"subject": subject, "kind": kind, "avoid": avoid, "unknown_avoid": unknown, "matched": matched,
            "seed": seed, "directions": picks}


def expand(code: str, worlds: list[dict], fam: dict, pair: dict) -> dict:
    m = re.match(r"^([a-z0-9-]+)/([a-z0-9-]+)/p(\d+)/([a-z]+)/([a-z]+)/([a-z]+)/d(\d+)@(\d+)$", code.strip())
    if not m:
        raise Fail(f'"{code}" is not a direction code. A code looks like almanac/fell-caslon/p1/margin/ruled/still/d2@4821 (run deal to get one; any part may be swapped)')
    wid, pr, pi, lay, tex, mot, di, jit = m.groups()
    w = next((x for x in worlds if x["id"] == wid), None)
    if not w:
        raise Fail(f'no world "{wid}". Run: direction.py worlds')
    if pr not in pair:
        raise Fail(f'no pairing "{pr}". Run: fonts.py pairings')
    if not 1 <= int(pi) <= len(w["palettes"]):
        raise Fail(f'{wid} has palettes p1 to p{len(w["palettes"])}, not p{pi}')
    if not 1 <= int(di) <= len(w["devices"]):
        raise Fail(f'{wid} has devices d1 to d{len(w["devices"])}, not d{di}')
    for name, table, val in (("layout", LAYOUTS, lay), ("texture", TEXTURES, tex), ("motion", MOTIONS, mot)):
        if val not in table:
            raise Fail(f'"{val}" is not a {name}. Use one of: {", ".join(table)}')
    preset = w["palettes"][int(pi) - 1]
    p = pair[pr]
    tokens = make_palette(preset, Rng(f"{wid}|{pi}|{jit}"))
    return {"world_id": wid, "pairing": p, "preset": preset, "layout": lay, "texture": tex, "motion": mot,
            "device": w["devices"][int(di) - 1], "tokens": tokens, "names": {k: fam[p[k]]["name"] for k in ("head", "body", "mono", "accent") if p.get(k)}}


def cmd_deal(a) -> int:
    avoid = [x for x in re.split(r"[,;]", a.avoid or "") if x.strip()]
    res = deal(a.subject, a.kind, avoid, a.seed, a.count)
    if a.json:
        out = dict(res)
        out["directions"] = [{
            "role": d["role"], "code": d["code"], "theme": d["world_id"], "world": d["world"]["name"],
            "brief": d["world"]["brief"], "pairing": d["pairing"]["id"], "fonts": d["names"],
            "palette": d["preset"]["name"], "ground": GROUND_CLASS[d["preset"]["strategy"]],
            "tokens": {k: v for k, v in d["tokens"].items() if not k.startswith("_")},
            "layout": d["layout"], "layout_how": LAYOUTS[d["layout"]], "texture": d["texture"],
            "texture_how": TEXTURES[d["texture"]], "motion": d["motion"], "motion_how": MOTIONS[d["motion"]],
            "signature": d["device"], "keep_plain": d["world"]["plain"]} for d in res["directions"]]
        print(json.dumps(out, indent=2))
        return 0
    print(f'Subject: {res["subject"]}')
    print(f'Kind: {res["kind"]}' + (f'    Avoiding: {", ".join(res["avoid"])}' if res["avoid"] else ""))
    if res["unknown_avoid"]:
        print(f'Not a known look (kept out by name only): {", ".join(res["unknown_avoid"])}')
    if not res["matched"]:
        print("No world matched the words of the subject, so these fit the page kind only.")
        print("If the subject has its own printed or physical world, name it yourself (references/directions.md) and borrow the parts below.")
    print(f'\n{len(res["directions"])} directions, each different in ground, type and layout. Choose one and commit to all of it.\n')
    for i, d in enumerate(res["directions"], 1):
        w, p, t = d["world"], d["pairing"], d["tokens"]
        n = d["names"]
        print(f'{i}. {w["name"].upper()}  ({d["role"]})')
        print(f'   code:      {d["code"]}')
        print(f'   World:     {w["brief"]}')
        faces = f'{n["head"]} for headings, {n["body"]} for text, {n["mono"]} for figures'
        if "accent" in n:
            faces += f', {n["accent"]} for a handwritten or second voice'
        print(f'   Type:      {faces}. {p["feel"]}')
        print(f'   Colour:    {d["preset"]["name"]} ({GROUND_WORD[d["preset"]["strategy"]]}): paper {t["paper"]}, ink {t["ink"]}, accent {t["accent"]}, accent-2 {t["accent-2"]}')
        print(f'   Layout:    {d["layout"]}. {LAYOUTS[d["layout"]]}')
        print(f'   Texture:   {d["texture"]}. {TEXTURES[d["texture"]]}')
        print(f'   Motion:    {d["motion"]}. {MOTIONS[d["motion"]]}')
        print(f'   Signature: {d["device"]}')
        print(f'   Keep plain: {w["plain"]}')
        print(f'   theme:     {d["world_id"]}   (record this in artifact.json)')
        print()
    print("Before building, write one sentence: what from THIS subject becomes the signature (which number, which list, which shape).")
    print("Then:")
    print("  direction.py tokens --code <code> --out <work>/style.css      writes the token block and prints the fonts command")
    print("  direction.py deal ... --seed 2                                 another hand, if none of these fits")
    return 0


# ── tokens ──────────────────────────────────────────────────────────────────
START, END = "/* tokens:start", "/* tokens:end */"


def token_block(code: str) -> tuple[str, dict]:
    worlds, fam, pair = load()
    d = expand(code, worlds, fam, pair)
    w = next(x for x in worlds if x["id"] == d["world_id"])
    p, t = d["pairing"], d["tokens"]
    ratio, hero, h1 = SCALES[w["scale"]]
    body_rem = 1.0625

    def stack(role: str) -> str:
        f = fam[p[role]]
        return f'"{f["name"]}", {fallback_stack(f["class"])}'

    dark = d["preset"]["strategy"] in DARK
    lines = [f"{START} (miracle-artifact-design direction.py)",
             f"   code:  {code}",
             f"   theme: {d['world_id']} / {d['preset']['name']}",
             "   Edit values here and nowhere else; then run: direction.py check <this file> */",
             ":root {",
             f"  color-scheme: {'dark' if dark else 'light'};"]
    notes = {"paper": "page ground", "card": "panels and raised areas", "ink": "text", "muted": "secondary text, still 4.5:1",
             "line": "hairlines and borders", "accent": "the one loud colour" + (" (a fill: put ink on it, never use it for text)" if t["_fill_accent"] else ""),
             "on-accent": "text on the accent", "accent-2": "second colour, used sparingly"}
    for k in REQUIRED:
        note = f"  /* {notes[k]} */" if k in notes else ""
        lines.append(f"  --{k}: {t[k]};{note}")
    lines.append(f"  --body: {stack('body')};")
    lines.append(f"  --head: {stack('head')};")
    lines.append(f"  --mono: {stack('mono')};")
    if p.get("accent"):
        lines.append(f"  --hand: {stack('accent')};  /* second voice: notes and asides only */")
    lines.append(f"  --radius: {w['radius']};")
    lines.append(f"  --head-weight: {p['head_weight']};")
    lines.append(f"  --head-tracking: {p['head_tracking']};")
    lines.append(f"  --head-case: {'uppercase' if p['head_caps'] else 'none'};")
    lines.append("  /* type scale: use these sizes and no others */")
    lines.append("  --t-small: 0.8125rem;")
    lines.append(f"  --t-body: {body_rem}rem;")
    lines.append(f"  --t-lead: {body_rem * ratio:.3f}rem;")
    lines.append(f"  --t-h3: {body_rem * ratio ** 1.5:.3f}rem;")
    lines.append(f"  --t-h2: {body_rem * ratio ** 2.5:.3f}rem;")
    lines.append(f"  --t-h1: {h1};")
    lines.append(f"  --t-hero: {hero};")
    lines.append("  /* spacing: multiples of one unit */")
    lines.append("  --u: 0.5rem;")
    lines.append("  --measure: 64ch;")
    lines.append("}")
    lines.append(END)
    return "\n".join(lines) + "\n", d


def fonts_command(p: dict, out_dir: str) -> str:
    return f'fonts.py get --pairing {p["id"]} --out {out_dir}/fonts.css'


def cmd_tokens(a) -> int:
    block, d = token_block(a.code)
    if not a.out:
        sys.stdout.write(block)
        return 0
    out = Path(a.out)
    if out.exists():
        old = out.read_text(encoding="utf-8")
        i, j = old.find(START), old.find(END)
        if i >= 0 and j > i:
            new = old[:i] + block.rstrip("\n") + old[j + len(END):]
            verb = "Replaced the token block in"
        elif a.force:
            new = block + "\n" + old
            verb = "Put the token block at the top of"
        else:
            raise Fail(f"{out} exists and has no token block to replace; pass --force to put the block at its top, or choose another --out")
    else:
        out.parent.mkdir(parents=True, exist_ok=True)
        new = block
        verb = "Wrote"
    out.write_text(new, encoding="utf-8")
    t = d["tokens"]
    problems = [f for f in check_tokens({k: v for k, v in t.items() if not k.startswith("_")}, {}) if f[0] == "FAIL"]
    print(f"{verb} {out}: theme {d['world_id']} / {d['preset']['name']}.")
    print(f"Tokens checked: {'all pass' if not problems else str(len(problems)) + ' failure(s); run direction.py check ' + str(out)}.")
    if t["_fill_accent"]:
        print("Note: --accent is a bright fill here. Put --ink on it. For coloured text or thin lines use --accent-2.")
    where = str(out.parent).replace("\\", "/")
    print("Next, fetch the typefaces (falls back to system fonts by itself when offline):")
    print(f"  {fonts_command(d['pairing'], where)}")
    print('In index.html: <link rel="stylesheet" href="fonts.css"> then <link rel="stylesheet" href="style.css">')
    print(f'In artifact.json: "theme": "{d["world_id"]}"')
    return 0


# ── check ───────────────────────────────────────────────────────────────────
NAMED = {"white": "#ffffff", "black": "#000000", "transparent": None}


def parse_colour(v: str) -> str | None:
    v = v.strip().lower()
    if v in NAMED:
        return NAMED[v]
    m = re.match(r"^#([0-9a-f]{3,8})$", v)
    if m and len(m.group(1)) in (3, 4, 6, 8):
        return rgb_to_hex(hex_to_rgb(m.group(1)[:6] if len(m.group(1)) >= 6 else m.group(1)[:3]))
    m = re.match(r"^(rgba?|hsla?|oklch|oklab)\(([^)]*)\)$", v)
    if not m:
        return None
    fn = m.group(1)
    parts = [x for x in re.split(r"[\s,/]+", m.group(2).strip()) if x][:3]
    if len(parts) < 3:
        return None

    def num(s: str, pct: float) -> float:
        if s == "none":
            return 0.0
        return float(s[:-1]) / 100 * pct if s.endswith("%") else float(re.sub(r"(deg|turn|rad)$", "", s))
    try:
        if fn.startswith("rgb"):
            return rgb_to_hex(tuple(num(x, 255) / 255 for x in parts))
        if fn.startswith("hsl"):
            h, s, l = num(parts[0], 360) % 360, num(parts[1], 1) if parts[1].endswith("%") else float(parts[1]) / 100, num(parts[2], 1) if parts[2].endswith("%") else float(parts[2]) / 100
            c = (1 - abs(2 * l - 1)) * s
            x = c * (1 - abs((h / 60) % 2 - 1))
            r, g, b = [(c, x, 0), (x, c, 0), (0, c, x), (0, x, c), (x, 0, c), (c, 0, x)][int(h // 60) % 6]
            mm = l - c / 2
            return rgb_to_hex((r + mm, g + mm, b + mm))
        if fn == "oklch":
            return hx(num(parts[0], 1), num(parts[1], 0.4), num(parts[2], 360))
        if fn == "oklab":
            aa, bb = num(parts[1], 0.4), num(parts[2], 0.4)
            return hx(num(parts[0], 1), math.hypot(aa, bb), math.degrees(math.atan2(bb, aa)) % 360)
    except ValueError:
        return None
    return None


def read_tokens(text: str) -> tuple[dict[str, str], dict[str, str], list[str]]:
    """Colour tokens (as hex), other custom properties (raw), and notes about what could not be read."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    raw: dict[str, str] = {}
    repeats: dict[str, int] = {}
    for m in re.finditer(r"--([a-z0-9-]+)\s*:\s*([^;{}]+)", text, flags=re.I):
        k = m.group(1).lower()
        if k in raw:
            repeats[k] = repeats.get(k, 1) + 1
            continue
        raw[k] = m.group(2).strip()
    notes: list[str] = []
    colours: dict[str, str] = {}

    def resolve(v: str, depth: int = 0) -> str:
        m = re.match(r"^var\(\s*--([a-z0-9-]+)\s*(?:,\s*(.+))?\)$", v.strip(), flags=re.I)
        if m and depth < 6:
            return resolve(raw.get(m.group(1).lower(), m.group(2) or ""), depth + 1)
        return v
    for k in REQUIRED:
        if k not in raw:
            continue
        c = parse_colour(resolve(raw[k]))
        if c is None:
            notes.append(f"--{k}: cannot read \"{raw[k]}\" as a colour (write hex, rgb(), hsl() or oklch())")
        else:
            colours[k] = c
        if k in repeats:
            notes.append(f"--{k} is defined {repeats[k]} times; the first one was checked")
    return colours, raw, notes


def describe(c: str) -> str:
    L, C, h = rgb_to_oklch(hex_to_rgb(c))
    return f"{c} oklch({L:.2f} {C:.3f} {h:.0f})"


def passing_colour(c: str, grounds: list[str], target: float) -> str | None:
    """The nearest colour of the same hue and chroma that reaches target on every ground."""
    L, C, h = rgb_to_oklch(hex_to_rgb(c))
    best = None
    for toward in (-1, 1):
        l2, cand = fit_L(L, C, h, grounds, target, toward)
        if min(contrast(cand, g) for g in grounds) >= target and (best is None or abs(l2 - L) < best[0]):
            best = (abs(l2 - L), cand)
    return best[1] if best else None


def check_tokens(t: dict[str, str], raw: dict[str, str]) -> list[tuple[str, str]]:
    """Findings as (level, sentence). Levels: FAIL must be fixed, NOTE is advice."""
    out: list[tuple[str, str]] = []
    missing = [k for k in REQUIRED if k not in t]
    if missing:
        out.append(("FAIL", "missing tokens: " + ", ".join("--" + k for k in missing) + ". Charts and the base stylesheet read these names."))
    if "paper" not in t:
        return out
    grounds = [(k, t[k]) for k in ("paper", "card") if k in t]
    gh = [g for _, g in grounds]

    def need(name: str, target: float, why: str, level: str = "FAIL") -> None:
        if name not in t:
            return
        for gname, g in grounds:
            r = contrast(t[name], g)
            if r < target:
                fix = passing_colour(t[name], gh, target + 0.05)
                tail = f" Use {describe(fix)} (same hue, {'darker' if luminance(hex_to_rgb(fix)) < luminance(hex_to_rgb(t[name])) else 'lighter'})." if fix else " No lightness of this hue passes on both grounds: move --paper and --card further from mid grey."
                out.append((level, f"--{name} {t[name]} on --{gname} {g} is {r:.2f}:1, needs {target}:1 ({why}).{tail}"))
                return

    need("ink", 4.5, "body text")
    need("muted", 4.5, "secondary text")
    for k in ("good", "warn", "bad"):
        need(k, 3.0, "state marks")
    for i in range(1, 7):
        need(f"s{i}", 3.0, "chart marks")
    if "ink" in t and min(contrast(t["ink"], g) for g in gh) < 7 and not any("--ink " in s for _, s in out):
        out.append(("NOTE", f"--ink is {min(contrast(t['ink'], g) for g in gh):.1f}:1 on the grounds. Long text reads better at 7:1 or more."))
    if "accent" in t and "on-accent" in t:
        r = contrast(t["on-accent"], t["accent"])
        if r < 4.5:
            cands = [c for c in (t.get("ink"), t.get("paper"), "#ffffff", "#111111") if c]
            best = max(cands, key=lambda c: contrast(c, t["accent"]))
            if contrast(best, t["accent"]) >= 4.5:
                out.append(("FAIL", f"--on-accent {t['on-accent']} on --accent {t['accent']} is {r:.2f}:1, needs 4.5:1 (button and flag text). Use {best} for --on-accent ({contrast(best, t['accent']):.1f}:1)."))
            else:
                fix = passing_colour(t["accent"], [t["on-accent"]], 4.55)
                out.append(("FAIL", f"--on-accent {t['on-accent']} on --accent {t['accent']} is {r:.2f}:1, needs 4.5:1." + (f" Change --accent to {describe(fix)}." if fix else "")))
    if "accent" in t:
        r = min(contrast(t["accent"], g) for g in gh)
        if r < 3:
            out.append(("NOTE", f"--accent {t['accent']} is {r:.2f}:1 on the ground: fine as a fill behind --ink, but do not use it for text, thin lines or icons. Use --accent-2 or --ink there."))
        elif r < 4.5:
            out.append(("NOTE", f"--accent {t['accent']} is {r:.2f}:1 on the ground: fine for headings of 24px and up and for marks, not for body-size links."))
    if "accent-2" in t:
        need("accent-2", 3.0, "marks and large type", "NOTE")
    if "line" in t:
        r = contrast(t["line"], t["paper"])
        if r < 1.25:
            fix = passing_colour(t["line"], [t["paper"]], 1.4)
            out.append(("FAIL", f"--line {t['line']} on --paper is {r:.2f}:1: rules will not be visible. Use {describe(fix) if fix else 'a colour further from the paper'}."))
        elif r < 3:
            out.append(("NOTE", f"--line is {r:.2f}:1 on --paper: right for hairlines and dividers. For the border of an input or a button use --ink or --muted (3:1 needed)."))

    series = [(f"s{i}", t[f"s{i}"]) for i in range(1, 7) if f"s{i}" in t]
    bad_pairs = []
    for (n1, c1), (n2, c2) in zip(series, series[1:]):
        d, kind = worst_dist(c1, c2)
        if d < SEP_FAIL:
            bad_pairs.append((n1, n2, d, kind))
    if bad_pairs:
        cols = [c for _, c in series]
        best_order = max(itertools.permutations(range(len(cols))),
                         key=lambda o: (o[0] == 0, min(worst_dist(cols[a], cols[b])[0] for a, b in zip(o, o[1:]))))
        best_min = min(worst_dist(cols[a], cols[b])[0] for a, b in zip(best_order, best_order[1:]))
        for n1, n2, d, kind in bad_pairs:
            msg = f"--{n1} {t[n1]} and --{n2} {t[n2]} are {d:.3f} apart under {kind} vision, need {SEP_FAIL} (neighbouring chart series)."
            out.append(("FAIL", msg))
        if best_min >= SEP_FAIL:
            out.append(("FAIL", "Fix by reordering, no colour needs to change: " + ", ".join(f"--s{i + 1}: {cols[o]}" for i, o in enumerate(best_order)) + "."))
        else:
            n1, n2, d, kind = min(bad_pairs, key=lambda x: x[2])
            L, C, h = rgb_to_oklch(hex_to_rgb(t[n2]))
            options = []
            for dl in (-0.22, -0.16, -0.1, 0.1, 0.16, 0.22):
                c = hx(L + dl, C, h)
                if min(contrast(c, g) for g in gh) >= 3 and worst_dist(c, t[n1])[0] >= SEP_FAIL:
                    options.append((abs(dl), c))
            if options:
                out.append(("FAIL", f"Fix: change --{n2} to {describe(min(options)[1])}: same hue, a different lightness, which every kind of vision can see."))
            else:
                out.append(("FAIL", f"Fix: give --{n2} a hue on the other side of the blue to yellow axis from --{n1} (blue against orange or yellow survives red-green deficiency), and make one of the two at least 0.12 lighter in OKLCH L."))
    else:
        close = [(n1, n2, *worst_dist(c1, c2)) for (n1, c1), (n2, c2) in zip(series, series[1:]) if worst_dist(c1, c2)[0] < SEP_NOTE]
        for n1, n2, d, kind in close:
            out.append(("NOTE", f"--{n1} and --{n2} are {d:.3f} apart under {kind} vision: passable, but label these series directly or keep them apart in the chart."))
    tri = [(n1, n2, dist(c1, c2, "tritan")) for (n1, c1), (n2, c2) in zip(series, series[1:]) if dist(c1, c2, "tritan") < SEP_FAIL]
    if tri and not bad_pairs:
        out.append(("NOTE", "Under tritan vision (rare) these neighbours are close: " + ", ".join(f"--{a}/--{b}" for a, b, _ in tri) + ". Direct labels cover it."))

    # Taste: the tells that a palette was not chosen.
    pL, pC, ph = rgb_to_oklch(hex_to_rgb(t["paper"]))
    if t["paper"] in ("#ffffff", "#000000"):
        hue = rgb_to_oklch(hex_to_rgb(t["accent"]))[2] if "accent" in t else 90
        sug = hx(0.975, 0.012, hue) if t["paper"] == "#ffffff" else hx(0.17, 0.02, hue)
        out.append(("NOTE", f"--paper is pure {'white' if t['paper'] == '#ffffff' else 'black'}, the untouched default. Tint it toward the accent: {sug}."))
    if "accent" in t:
        aL, aC, ah = rgb_to_oklch(hex_to_rgb(t["accent"]))
        if 262 <= ah <= 312 and aC > 0.12 and pC < 0.03:
            out.append(("NOTE", f"--accent is a saturated indigo or violet (hue {ah:.0f}) on a neutral ground: the most common machine default. Keep it only if the subject is purple; otherwise take a hue from the subject's own world."))
    for k in ("body", "head"):
        v = raw.get(k, "")
        first = v.split(",")[0].strip().strip("\"'").lower()
        if first in OVERUSED:
            out.append(("NOTE", f"--{k} starts with {first.title()}, a face seen on every default page. Run fonts.py pairings and pick one that belongs to the subject."))
        elif first in ("system-ui", "sans-serif", "-apple-system", "ui-sans-serif", "arial", "helvetica"):
            out.append(("NOTE", f"--{k} starts with {first}: the platform default. Name a real face first (fonts.py), then the system stack as fallback."))
    return out


OVERUSED = {"inter", "roboto", "open sans", "lato", "montserrat", "poppins", "space grotesk", "playfair display",
            "raleway", "oswald", "bebas neue", "dm sans", "manrope", "geist", "instrument serif", "cormorant",
            "cormorant garamond"}


def cmd_check(a) -> int:
    texts = []
    for f in a.files:
        try:
            texts.append(Path(f).read_text(encoding="utf-8", errors="replace"))
        except OSError as e:
            raise Fail(f"cannot read {f}: {e.strerror or e}")
    t, raw, notes = read_tokens("\n".join(texts))
    if not t:
        raise Fail(f"no colour tokens (--paper, --ink, ...) found in {', '.join(a.files)}. Write them with: direction.py tokens --code <code> --out <file>")
    findings = [("NOTE", n) for n in notes] + check_tokens(t, raw)
    fails = [f for f in findings if f[0] == "FAIL"]
    if a.json:
        print(json.dumps({"ok": not fails, "tokens": t, "findings": [{"level": l, "message": m} for l, m in findings]}, indent=2))
    else:
        print(f"Checked {len(t)} colour tokens from {', '.join(a.files)}.")
        for level, msg in findings:
            print(f"{level}  {msg}")
        if not findings:
            print("All pass: text contrast, chart series contrast and colour-vision separation.")
        elif not fails:
            print("No failures. Notes are advice.")
        else:
            print(f"{len(fails)} failure(s). Fix them in the token block and run check again.")
    return 1 if fails else 0


# ── lint ────────────────────────────────────────────────────────────────────
# (pattern, level, message). WARN: breaks or misbehaves in Firefox or iPhone Safari. NOTE: a tell of default design.
COMPAT = [
    (r"\bfield-sizing\s*:", "WARN", "field-sizing is Chromium-only. Size the field with rows/cols or min-height; grow a textarea with a short script."),
    (r"\binterpolate-size\s*:|calc-size\(", "WARN", "interpolate-size and calc-size() are Chromium-only. Animate grid-template-rows from 0fr to 1fr to open a panel."),
    (r"\b(anchor-name|position-anchor|position-area)\s*:|\banchor\(", "WARN", "CSS anchor positioning is not in Firefox. Put the popover inside a position: relative parent and place it with top/left."),
    (r"\b(animation-timeline|scroll-timeline|view-timeline)\s*:", "WARN", "Scroll-driven animation is not on by default in Firefox. Wrap it in @supports (animation-timeline: view()) and make the page complete without it."),
    (r"\btext-box(-trim|-edge)?\s*:", "WARN", "text-box-trim is not in Firefox. Do not rely on it for alignment; set line-height: 1 and pad by hand."),
    (r"\bcorner-shape\s*:", "WARN", "corner-shape is Chromium-only. Cut corners with clip-path: polygon()."),
    (r"\breading-flow\s*:", "WARN", "reading-flow is Chromium-only. Put the elements in reading order in the HTML."),
    (r"sibling-(index|count)\(", "WARN", "sibling-index() is Chromium-only. Set style=\"--i:3\" on each item and use var(--i)."),
    (r"::scroll-(button|marker)", "WARN", "::scroll-button and ::scroll-marker are Chromium-only. Write real buttons that call scrollBy()."),
    (r"@view-transition|\bview-transition-name\s*:", "WARN", "View transitions are partial in Firefox. Treat them as an extra: the page must work with none."),
    (r"-webkit-box-reflect", "WARN", "-webkit-box-reflect does nothing in Firefox. Draw the reflection as a flipped copy with a mask."),
    (r"(?<![-\w])initial-letter\s*:", "WARN", "initial-letter is not in Firefox. Use the float drop cap in references/typography.md."),
    (r"@container\s+style\(", "WARN", "Container style queries are not in Firefox. Switch on a class or a data attribute."),
    (r"appearance\s*:\s*base-select|::picker\(", "WARN", "Customisable select is Chromium-only. Style the closed select and leave the list native, or build a radio group."),
    (r"overflow(-[xy])?\s*:\s*overlay", "WARN", "overflow: overlay is gone from every browser. Use overflow: auto."),
    (r"\bmasonry\b", "WARN", "CSS masonry is not shipped. Use CSS columns for a masonry of text cards, or fixed grid spans."),
    (r"background-attachment\s*:\s*fixed", "WARN", "background-attachment: fixed is ignored on iPhone. Put the background on a position: fixed pseudo-element behind the page."),
    (r"(fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs\.|@import\s+url\(\s*[\"']?https?:)", "WARN", "The page cannot fetch anything from outside. Embed fonts with fonts.py and write scripts inline."),
]
TELLS = [
    (r"background-clip\s*:\s*text", "NOTE", "Gradient-filled text is the best-known tell of a generated page. Use one flat colour; put the interest in the size and the face."),
    (r"transition\s*:\s*all\b", "NOTE", "transition: all animates layout by accident. Name the properties: transition: transform .15s, background-color .15s."),
    (r"text-align\s*:\s*justify", "NOTE", "Justified text opens rivers on a phone. Use left alignment with hyphens: auto."),
]


def lint_text(name: str, text: str, all_text: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    css = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    for pat, level, msg in COMPAT + TELLS:
        m = re.search(pat, css, flags=re.I)
        if m:
            line = css.count("\n", 0, m.start()) + 1
            out.append((level, f"{name}:{line}: {msg}"))
    if re.search(r"(?<!-webkit-)backdrop-filter\s*:", css) and "-webkit-backdrop-filter" not in css:
        out.append(("WARN", f"{name}: backdrop-filter has no -webkit-backdrop-filter beside it; older iPhones need both. Also give the panel a solid enough background to read without the blur."))
    if re.search(r"(?<!-webkit-)mask(-image)?\s*:", css) and "-webkit-mask" not in css:
        out.append(("WARN", f"{name}: mask has no -webkit-mask beside it. Write both lines with the same value."))
    if re.search(r"(?<!-webkit-)user-select\s*:", css) and "-webkit-user-select" not in css:
        out.append(("WARN", f"{name}: user-select needs -webkit-user-select as well for Safari."))
    if re.search(r"\b100vh\b", css) and not re.search(r"\b100[ds]vh\b", css):
        out.append(("WARN", f"{name}: 100vh is taller than the visible screen on iPhone. Write min-height: 100vh; then min-height: 100dvh; on the next line."))
    for m in re.finditer(r"(?:^|[};])\s*(?:html\s*,\s*)?body\s*\{[^}]*?font-size\s*:\s*(\d+(?:\.\d+)?)px", css, flags=re.I):
        if float(m.group(1)) < 16:
            out.append(("WARN", f"{name}: body text is {m.group(1)}px. The floor is 16px; 17px reads better on a phone."))
    for m in re.finditer(r"(input|select|textarea)[^{};]*\{[^}]*?font-size\s*:\s*(\d+(?:\.\d+)?)px", css, flags=re.I):
        if float(m.group(2)) < 16:
            out.append(("WARN", f"{name}: a form field is {m.group(2)}px. Under 16px, iPhone Safari zooms the page when the field is tapped. Use 16px or more."))
            break
    if re.search(r"@keyframes|animation\s*:|animation-name\s*:", css) and "prefers-reduced-motion" not in all_text:
        out.append(("WARN", f"{name}: there is animation but no @media (prefers-reduced-motion: reduce) rule anywhere. Add the block from references/motion.md."))
    if re.search(r"outline\s*:\s*(none|0)\b", css) and ":focus-visible" not in all_text:
        out.append(("WARN", f"{name}: outline is removed and nothing replaces it. Add :focus-visible {{ outline: 2px solid var(--accent); outline-offset: 2px }}."))
    if re.search(r":hover", css) and not re.search(r"@media[^{]*\(\s*hover\s*:\s*hover", all_text):
        out.append(("NOTE", f"{name}: hover styles stay stuck after a tap on iPhone. Wrap hover-only effects in @media (hover: hover) and give :active a state."))
    if name.lower().endswith((".html", ".htm")) and not re.search(r"<meta[^>]+name=[\"']?viewport", text, flags=re.I):
        out.append(("WARN", f"{name}: no viewport meta tag, so iPhone shows the desk layout shrunk. Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">."))

    # Tells that need counting.
    soft = [m for m in re.finditer(r"box-shadow\s*:\s*([^;}]+)", css) if re.search(r"\d+px\s+\d+px\s+[1-9]\d*px", m.group(1))]
    if len(soft) >= 4:
        out.append(("NOTE", f"{name}: {len(soft)} soft drop shadows. Use one elevation for the one thing that floats, or hard offset shadows, or none."))
    centred = len(re.findall(r"text-align\s*:\s*center", css))
    if centred >= 4:
        out.append(("NOTE", f"{name}: text is centred in {centred} rules. Centre one thing (the hero); left-align the rest so the eye has an edge to follow."))
    if len(re.findall(r"border-left\s*:\s*[3-9]px\s+solid", css)) >= 1 and re.search(r"border-radius", css):
        out.append(("NOTE", f"{name}: a thick coloured left border on a box is the stock callout. Mark the callout the way this page's world would (a stamp, a margin note, a rule above)."))
    grads = re.findall(r"(?:linear|radial|conic)-gradient\(([^;{}]*)", css)
    for g in grads:
        hues = []
        for hexc in re.findall(r"#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b", g):
            L, C, h = rgb_to_oklch(hex_to_rgb(hexc))
            if C > 0.1:
                hues.append(h)
        if len(hues) >= 2 and sum(1 for h in hues if h >= 255 or h <= 12) >= 2:
            out.append(("NOTE", f"{name}: a blue-violet-pink gradient. This is the default look of generated pages. Use flat colour from the palette, or a gradient between two lightnesses of one hue."))
            break
    emoji = re.findall(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]", text)
    if len(emoji) >= 4:
        out.append(("NOTE", f"{name}: {len(emoji)} emoji used as icons or decoration. They render differently on each device and read as filler. Draw small SVG glyphs in the page's own line weight, or use none."))
    for m in re.finditer(r"font-family\s*:\s*([^;}]+)", css):
        first = m.group(1).split(",")[0].strip().strip("\"'").lower()
        if first in OVERUSED:
            out.append(("NOTE", f"{name}: font-family starts with {first.title()}, a face on every default page. Pick a pairing with fonts.py pairings."))
            break
    if re.search(r"background(-color)?\s*:\s*(#fff(fff)?|white|#000(000)?|black)\s*[;}]", css, flags=re.I):
        out.append(("NOTE", f"{name}: a pure white or pure black background. Use var(--paper) and var(--card), which carry a tint."))
    hexes = set(h.lower() for h in re.findall(r"#[0-9a-fA-F]{6}\b", re.sub(r"--[a-z0-9-]+\s*:[^;]+;", "", css)))
    if len(hexes) > 8:
        out.append(("NOTE", f"{name}: {len(hexes)} hard-coded colours outside the token block. Use the tokens (and color-mix() of them) so the page keeps one palette."))
    return out


def cmd_lint(a) -> int:
    texts = {}
    for f in a.files:
        try:
            texts[f] = Path(f).read_text(encoding="utf-8", errors="replace")
        except OSError as e:
            raise Fail(f"cannot read {f}: {e.strerror or e}")
    all_text = "\n".join(texts.values())
    findings: list[tuple[str, str]] = []
    for f, text in texts.items():
        # A data: URI is megabytes of base64 that only slows the search down.
        text = re.sub(r"url\(\s*[\"']?data:[^)]{200,}\)", "url(data:)", text)
        findings += lint_text(Path(f).name, text, all_text)
    warns = [f for f in findings if f[0] == "WARN"]
    if a.json:
        print(json.dumps({"ok": not warns, "findings": [{"level": l, "message": m} for l, m in findings]}, indent=2))
    else:
        for level, msg in findings:
            print(f"{level}  {msg}")
        if not findings:
            print("Nothing found: no Chromium-only CSS, no iPhone traps, none of the listed tells.")
        else:
            print(f"{len(warns)} warning(s) to fix, {len(findings) - len(warns)} note(s) to consider.")
        print("This reads the source only. Still look at the page at 1280 and 390 wide (craft review in SKILL.md).")
    return 1 if warns else 0


# ── worlds, show, selftest ──────────────────────────────────────────────────
def cmd_worlds(a) -> int:
    worlds, fam, pair = load()
    if a.json:
        print(json.dumps([{k: w[k] for k in ("id", "name", "kinds", "near", "brief")} for w in worlds], indent=2))
        return 0
    print("Worlds (id: name [page kinds]). The hub's own looks that each sits near are in brackets at the end.")
    for w in worlds:
        if a.kind and KIND_ALIASES.get(a.kind, a.kind) not in w["kinds"]:
            continue
        print(f'- {w["id"]}: {w["name"]} [{", ".join(w["kinds"])}] (near: {", ".join(w["near"])})')
    print("\nSee one in full: direction.py show <id>")
    return 0


def cmd_show(a) -> int:
    worlds, fam, pair = load()
    w = next((x for x in worlds if x["id"] == a.world), None)
    if not w:
        raise Fail(f'no world "{a.world}". Run: direction.py worlds')
    print(f'{w["name"]} ({w["id"]})')
    print(w["brief"])
    print(f'Good for: {", ".join(w["kinds"])}. Near: {", ".join(w["near"])}.')
    print("Type pairings:")
    for p in w["pairings"]:
        print(f'  {p}: {pair[p]["feel"]}')
    print("Palettes:")
    for i, p in enumerate(w["palettes"], 1):
        t = make_palette(p, Rng(f'{w["id"]}|{i}|1000'))
        print(f'  p{i} {p["name"]} ({GROUND_WORD[p["strategy"]]}): paper {t["paper"]} ink {t["ink"]} accent {t["accent"]} accent-2 {t["accent-2"]}')
    print(f'Layouts: {", ".join(w["layouts"])}.  Textures: {", ".join(w["textures"])}.  Motion: {", ".join(w["motions"])}.')
    print("Signature devices:")
    for i, d in enumerate(w["devices"], 1):
        print(f"  d{i} {d}")
    print(f'Keep plain: {w["plain"]}')
    print(f'A code for this world: {w["id"]}/{w["pairings"][0]}/p1/{w["layouts"][0]}/{w["textures"][0]}/{w["motions"][0]}/d1@1000')
    return 0


def cmd_selftest(a) -> int:
    worlds, fam, pair = load()
    bad = 0

    def fail(msg: str) -> None:
        nonlocal bad
        bad += 1
        print("FAIL " + msg)
    ids = set()
    for w in worlds:
        if w["id"] in ids:
            fail(f'{w["id"]}: duplicate id')
        ids.add(w["id"])
        for p in w["pairings"]:
            if p not in pair:
                fail(f'{w["id"]}: pairing {p} is not in typefaces.json')
        for k in w["kinds"]:
            if k not in KINDS:
                fail(f'{w["id"]}: unknown kind {k}')
            elif not set(KINDS[k].split()) & set(w["layouts"]):
                fail(f'{w["id"]}: no layout fits kind {k}')
        for name, table, vals in (("layout", LAYOUTS, w["layouts"]), ("texture", TEXTURES, w["textures"]), ("motion", MOTIONS, w["motions"])):
            for v in vals:
                if v not in table:
                    fail(f'{w["id"]}: unknown {name} {v}')
        if w["scale"] not in SCALES:
            fail(f'{w["id"]}: unknown scale {w["scale"]}')
        for i, p in enumerate(w["palettes"], 1):
            for jit in (1000, 4242, 9999):
                try:
                    t = make_palette(p, Rng(f'{w["id"]}|{i}|{jit}'))
                except Fail as e:
                    fail(f'{w["id"]} p{i}: {e}')
                    continue
                for level, msg in check_tokens({k: v for k, v in t.items() if not k.startswith("_")}, {}):
                    if level == "FAIL":
                        fail(f'{w["id"]} p{i} @{jit}: {msg}')
    for p in pair.values():
        for role in ("head", "body", "mono", "accent"):
            if p.get(role) and p[role] not in fam:
                fail(f'pairing {p["id"]}: {role} {p[role]} is not a family')
    for k in KINDS:
        n = sum(1 for w in worlds if k in w["kinds"])
        if n < 8:
            fail(f"kind {k}: only {n} worlds")
        try:
            a1 = deal("a test subject about the garden budget", k, ["swiss", "terminal"], "1", 3)
            a2 = deal("a test subject about the garden budget", k, ["swiss", "terminal"], "1", 3)
            if [d["code"] for d in a1["directions"]] != [d["code"] for d in a2["directions"]]:
                fail(f"kind {k}: the same seed gave two different deals")
            for d in a1["directions"]:
                token_block(d["code"])
        except Fail as e:
            fail(f"kind {k}: {e}")
    print(f"{len(worlds)} worlds, {len(pair)} pairings, {sum(len(w['palettes']) for w in worlds)} palettes checked at three jitters each.")
    print("All consistent." if not bad else f"{bad} problem(s).")
    return 1 if bad else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="direction.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    d = sub.add_parser("deal", help="deal a few different, coherent directions for a page")
    d.add_argument("--subject", required=True, help="what the page is about, in a sentence")
    d.add_argument("--kind", default="report", help="report, dashboard, tool, explainer, guide, comparison, fun or answer")
    d.add_argument("--avoid", default="", help="comma list of themes used recently (the theme of the last few artifacts)")
    d.add_argument("--seed", default="1", help="change it for a different hand; the same seed always deals the same")
    d.add_argument("--count", type=int, default=3, choices=range(1, 6))
    d.add_argument("--json", action="store_true")
    d.set_defaults(fn=cmd_deal)

    t = sub.add_parser("tokens", help="write the :root token block for a direction code")
    t.add_argument("--code", required=True, help="a code printed by deal; any part of it may be swapped by hand")
    t.add_argument("--out", help="style.css to write. An existing token block in it is replaced; without --out the block is printed")
    t.add_argument("--force", action="store_true", help="put the block at the top of an existing file that has none")
    t.set_defaults(fn=cmd_tokens)

    c = sub.add_parser("check", help="check the colour tokens in CSS or HTML files for contrast and colour-vision separation")
    c.add_argument("files", nargs="+")
    c.add_argument("--json", action="store_true")
    c.set_defaults(fn=cmd_check)

    l = sub.add_parser("lint", help="find CSS that fails in Firefox or iPhone Safari, and the tells of default design")
    l.add_argument("files", nargs="+")
    l.add_argument("--json", action="store_true")
    l.set_defaults(fn=cmd_lint)

    w = sub.add_parser("worlds", help="list the worlds")
    w.add_argument("--kind")
    w.add_argument("--json", action="store_true")
    w.set_defaults(fn=cmd_worlds)

    s = sub.add_parser("show", help="everything about one world")
    s.add_argument("world")
    s.set_defaults(fn=cmd_show)

    st = sub.add_parser("selftest", help="check worlds.json and typefaces.json against each other and every palette against the rules")
    st.set_defaults(fn=cmd_selftest)

    a = ap.parse_args(argv)
    try:
        return a.fn(a)
    except Fail as e:
        print(f"direction.py: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
