#!/usr/bin/env python3
"""Real typefaces for a page that cannot fetch anything.

An artifact runs in a sandbox with no network, but data: fonts work. This tool
fetches open-licence families from the npm registry (the @fontsource/* and
@fontsource-variable/* packages), caches the package, takes the latin woff2
files for the weights you ask for, and writes one CSS file of @font-face rules.

  fonts.py list                      curated families, what each is good for
  fonts.py pairings                  curated head + body + mono sets
  fonts.py get fraunces:600 figtree:400,600 --out work/fonts.css
  fonts.py get --pairing almanac --out work/fonts.css
  fonts.py verify                    fetch every curated family and report

Weights: "400,600" static files, "400i" an italic, "var" the variable file
(one file, every weight), "vari" variable italic, "var.opsz" another axis file.
Offline with an empty cache it writes a CSS file with no @font-face and prints
the system stacks to use, so the page still reads well.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

REGISTRY = "https://registry.npmjs.org"
HERE = Path(__file__).resolve().parent
DATA = HERE / "typefaces.json"
MAX_TARBALL = 80 * 1024 * 1024   # refuse a package larger than this
MAX_MEMBER = 3 * 1024 * 1024     # refuse a single font file larger than this
WARN_TOTAL = 350 * 1024          # raw bytes of fonts a page should stay under
SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

# System stacks by class: what to fall back to when a family is missing or
# still loading. Every stack ends in a generic family.
FALLBACK = {
    "oldstyle": '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
    "transitional": 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif',
    "didone": 'Didot, "Bodoni 72", "Bodoni MT", "Times New Roman", serif',
    "slab": 'Rockwell, "Rockwell Nova", "Roboto Slab", "DejaVu Serif", Georgia, serif',
    "grotesque": '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif',
    "geometric": 'Futura, "Century Gothic", "Avenir Next", Avenir, "URW Gothic", sans-serif',
    "humanist": '"Avenir Next", Avenir, "Segoe UI", Candara, "Noto Sans", sans-serif',
    "rounded": 'ui-rounded, "Arial Rounded MT Bold", "Hiragino Maru Gothic ProN", "Varela Round", sans-serif',
    "condensed": '"DIN Condensed", "Avenir Next Condensed", "Arial Narrow", "Liberation Sans Narrow", sans-serif',
    "heavy": 'Impact, Haettenschweiler, "Arial Black", "Franklin Gothic Heavy", sans-serif',
    "deco": 'Futura, "Century Gothic", "Gill Sans", "Avenir Next", sans-serif',
    "typewriter": '"American Typewriter", "Courier New", Courier, monospace',
    "mono": 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
    "pixel": 'ui-monospace, Menlo, Consolas, "Liberation Mono", monospace',
    "hand": '"Bradley Hand", "Segoe Print", "Marker Felt", "Comic Sans MS", cursive',
    "stencil": '"Stencil Std", Stencil, Impact, "Arial Black", sans-serif',
}
CATEGORY_CLASS = {"serif": "transitional", "sans-serif": "grotesque", "monospace": "mono",
                  "handwriting": "hand", "display": "grotesque"}


class Fail(Exception):
    """A problem the caller can act on: one clear sentence."""


class Offline(Exception):
    """The registry could not be reached and nothing usable is cached."""


# ── data ────────────────────────────────────────────────────────────────────
def load_data() -> dict:
    try:
        return json.loads(DATA.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise Fail(f"cannot read {DATA}: {e}")


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    if not SLUG.match(s):
        raise Fail(f'"{name}" is not a family name: use letters, digits and spaces, for example "Source Serif 4"')
    return s


def family_entry(data: dict, slug: str) -> dict | None:
    for f in data["families"]:
        if f["id"] == slug:
            return f
    return None


def stack_for(name: str, cls: str) -> str:
    return f'"{name}", {FALLBACK.get(cls, FALLBACK["grotesque"])}'


# ── cache and network ───────────────────────────────────────────────────────
def cache_dir(arg: str | None) -> Path:
    if arg:
        p = Path(arg)
    elif os.environ.get("MIRACLE_FONT_CACHE"):
        p = Path(os.environ["MIRACLE_FONT_CACHE"])
    elif os.name == "nt":
        p = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "miracle-fonts"
    else:
        p = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "miracle-fonts"
    try:
        p.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryFile(dir=p):
            return p
    except OSError as e:
        if arg or os.environ.get("MIRACLE_FONT_CACHE"):
            raise Fail(f"cannot write to the font cache {p}: {e.strerror}. Name a folder you can write to") from None
    # A sandbox may keep the home folder read-only. The cache only saves a download, so the temporary folder will do.
    p = Path(tempfile.gettempdir()) / "miracle-fonts"
    p.mkdir(parents=True, exist_ok=True)
    return p


def http_get(url: str, limit: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "artifact-fonts/1", "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            body = r.read(limit + 1)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise Fail(f"not found on the registry: {url}")
        raise Offline(f"registry answered {e.code} for {url}")
    except (urllib.error.URLError, OSError, TimeoutError) as e:
        raise Offline(f"cannot reach {url}: {getattr(e, 'reason', e)}")
    if len(body) > limit:
        raise Fail(f"{url} is larger than {limit // (1024 * 1024)} MB; refusing it")
    return body


def package_tarball(slug: str, variable: bool, cache: Path, offline: bool) -> tuple[bytes, str]:
    """The package's tarball bytes and version: from the registry, else from the cache."""
    scope = "@fontsource-variable" if variable else "@fontsource"
    prefix = f"{'var' if variable else 'static'}__{slug}__"
    cached = sorted(cache.glob(prefix + "*.tgz"), key=lambda p: p.stat().st_mtime, reverse=True)
    fresh = cached and (time.time() - cached[0].stat().st_mtime) < 30 * 86400
    if cached and (offline or fresh):
        return cached[0].read_bytes(), cached[0].name[len(prefix):-4]
    if offline:
        raise Offline(f"{scope}/{slug} is not in the cache at {cache}")
    try:
        meta = json.loads(http_get(f"{REGISTRY}/{scope}/{slug}/latest", 4 * 1024 * 1024))
        version = str(meta["version"])
        url = str(meta["dist"]["tarball"])
        if not re.match(r"^[0-9A-Za-z.+-]+$", version) or not url.startswith(REGISTRY + "/"):
            raise Fail(f"unexpected registry answer for {scope}/{slug}")
        blob = http_get(url, MAX_TARBALL)
        integrity = str(meta["dist"].get("integrity", ""))
        if integrity.startswith("sha512-"):
            if base64.b64encode(hashlib.sha512(blob).digest()).decode() != integrity[7:]:
                raise Fail(f"{scope}/{slug} {version}: the download does not match the registry's checksum")
    except Offline:
        if cached:
            return cached[0].read_bytes(), cached[0].name[len(prefix):-4]
        raise
    except (ValueError, KeyError) as e:
        raise Fail(f"unexpected registry answer for {scope}/{slug}: {e}")
    tmp = cache / f"{prefix}{version}.tgz.part"
    tmp.write_bytes(blob)
    tmp.replace(cache / f"{prefix}{version}.tgz")
    return blob, version


class Package:
    """A fontsource package read in memory. Nothing is ever extracted to disk by a member's own path."""

    def __init__(self, blob: bytes, slug: str, version: str):
        self.slug, self.version = slug, version
        self.files: dict[str, tarfile.TarInfo] = {}
        try:
            self.tar = tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz")
            for m in self.tar:
                # Only plain files directly under package/ or package/files/ with a safe name.
                if m.isfile() and re.match(r"^package/(files/)?[A-Za-z0-9._-]+$", m.name):
                    self.files[m.name[len("package/"):]] = m
        except (tarfile.TarError, OSError, EOFError) as e:
            raise Fail(f"{slug}: the package is not a readable tarball ({e})")
        self.meta = self._json("metadata.json")
        self.unicode = self._json("unicode.json", required=False) or {}

    def _read(self, name: str, limit: int = MAX_MEMBER) -> bytes | None:
        m = self.files.get(name)
        if m is None:
            return None
        if m.size > limit:
            raise Fail(f"{self.slug}: {name} is {m.size} bytes, more than a font file should be")
        f = self.tar.extractfile(m)
        return f.read(limit + 1)[:limit] if f else None

    def _json(self, name: str, required: bool = True):
        raw = self._read(name, 1024 * 1024)
        if raw is None:
            if required:
                raise Fail(f"{self.slug}: the package has no {name}")
            return None
        try:
            return json.loads(raw)
        except ValueError:
            raise Fail(f"{self.slug}: {name} is not JSON")

    @property
    def family(self) -> str:
        fam = str(self.meta.get("family") or self.slug)
        return re.sub(r'["\\;{}<>]', "", fam)[:60]

    def weights(self) -> list[int]:
        return sorted(int(w) for w in self.meta.get("weights", []) if str(w).isdigit())

    def has_italic(self) -> bool:
        return "italic" in self.meta.get("styles", [])

    def wght_range(self) -> tuple[int, int] | None:
        v = self.meta.get("variable")
        if isinstance(v, dict) and isinstance(v.get("wght"), dict):
            try:
                return int(float(v["wght"]["min"])), int(float(v["wght"]["max"]))
            except (KeyError, ValueError):
                return None
        return None

    def font(self, subset: str, key: str, style: str) -> tuple[str, bytes] | None:
        name = f"files/{self.slug}-{subset}-{key}-{style}.woff2"
        raw = self._read(name)
        if raw is None or raw[:4] != b"wOF2":
            return None
        return name.split("/", 1)[1], raw


def open_package(slug: str, variable: bool, cache: Path, offline: bool) -> Package:
    blob, version = package_tarball(slug, variable, cache, offline)
    return Package(blob, slug, version)


# ── get ─────────────────────────────────────────────────────────────────────
def parse_spec(spec: str) -> tuple[str, list[str]]:
    name, _, w = spec.partition(":")
    parts = [p.strip().lower() for p in (w or "400").split(",") if p.strip()]
    for p in parts:
        if not re.match(r"^(\d{3}i?|vari?(\.[a-z]+)?)$", p):
            raise Fail(f'"{p}" in "{spec}" is not a weight: use 400, 400i, var, vari or var.opsz')
    return slugify(name), parts


def face_css(family: str, weight: str, style: str, src: str, urange: str | None) -> str:
    lines = [f'  font-family: "{family}";', f"  font-style: {style};", f"  font-weight: {weight};",
             "  font-display: swap;", f'  src: url({src}) format("woff2");']
    if urange:
        lines.append(f"  unicode-range: {urange};")
    return "@font-face {\n" + "\n".join(lines) + "\n}\n"


def collect(slug: str, parts: list[str], subsets: list[str], cache: Path, offline: bool):
    """Yield (family, weight-css, style, file name, bytes, subset, unicode-range) for one family."""
    want_var = [p for p in parts if p.startswith("var")]
    want_static = [p for p in parts if not p.startswith("var")]
    out = []
    family = None
    if want_static:
        pkg = open_package(slug, False, cache, offline)
        family = pkg.family
        for p in want_static:
            w, style = p.rstrip("i"), ("italic" if p.endswith("i") else "normal")
            for sub in subsets:
                got = pkg.font(sub, w, style)
                if got is None:
                    if sub != subsets[0]:
                        continue
                    have = ", ".join(str(x) for x in pkg.weights()) or "none"
                    ital = "has italics" if pkg.has_italic() else "has no italic"
                    raise Fail(f"{pkg.family} has no {w} {style} in {sub}. It has weights {have} and {ital}.")
                out.append((pkg.family, w, style, got[0], got[1], sub, pkg.unicode.get(sub)))
    if want_var:
        try:
            pkg = open_package(slug, True, cache, offline)
        except Fail as e:
            if "not found" in str(e):
                raise Fail(f"{slug} has no variable package; ask for weights instead, for example {slug}:400,700")
            raise
        family = family or pkg.family
        rng = pkg.wght_range()
        for p in want_var:
            style = "italic" if p.split(".")[0] == "vari" else "normal"
            axis = p.split(".")[1] if "." in p else "wght"
            for sub in subsets:
                got = pkg.font(sub, axis, style)
                if got is None:
                    if sub != subsets[0]:
                        continue
                    axes = sorted({m.group(1) for n in pkg.files
                                   if (m := re.match(rf"files/{re.escape(slug)}-{sub}-([a-z]+)-{style}\.woff2$", n))})
                    raise Fail(f"{pkg.family} variable has no {axis} {style} file in {sub}. It has: {', '.join(axes) or 'none'}.")
                wcss = f"{rng[0]} {rng[1]}" if rng else "400"
                out.append((family, wcss, style, got[0], got[1], sub, pkg.unicode.get(sub)))
    return out


def cmd_get(a) -> int:
    data = load_data()
    specs = list(a.spec)
    roles: dict[str, str] = {}
    if a.pairing:
        pr = next((p for p in data["pairings"] if p["id"] == a.pairing), None)
        if not pr:
            raise Fail(f'no pairing "{a.pairing}". Run: fonts.py pairings')
        seen = {}
        for role in ("head", "body", "mono", "accent"):
            fid = pr.get(role)
            if not fid:
                continue
            roles[role] = fid
            w = pr.get("weights", {}).get(role, "400")
            seen[fid] = sorted(set(seen.get(fid, [])) | set(w.split(",")))
        specs = [f"{fid}:{','.join(w)}" for fid, w in seen.items()] + specs
    if not specs:
        raise Fail('name at least one family, for example: fonts.py get fraunces:600 figtree:400,600 --out fonts.css')
    subsets = [s.strip() for s in a.subsets.split(",") if s.strip()]
    if not subsets or any(not SLUG.match(s) for s in subsets):
        raise Fail("--subsets is a comma list such as latin or latin,latin-ext")
    cache = cache_dir(a.cache)
    out = Path(a.out)
    files_dir = Path(a.files) if a.files else None

    css: list[str] = []
    report: list[str] = []
    stacks: dict[str, str] = {}
    total = 0
    offline_hit: list[str] = []
    for spec in specs:
        slug, parts = parse_spec(spec)
        entry = family_entry(data, slug)
        try:
            faces = collect(slug, parts, subsets, cache, a.offline)
        except Offline as e:
            offline_hit.append(str(e))
            name = entry["name"] if entry else slug.replace("-", " ").title()
            cls = entry["class"] if entry else "grotesque"
            stacks[slug] = FALLBACK.get(cls, FALLBACK["grotesque"])
            report.append(f"  {name}: NOT EMBEDDED, falls back to the system stack")
            continue
        fam = faces[0][0]
        cls = entry["class"] if entry else "grotesque"
        stacks[slug] = stack_for(fam, cls)
        for family, wcss, style, fname, raw, sub, urange in faces:
            total += len(raw)
            if files_dir:
                files_dir.mkdir(parents=True, exist_ok=True)
                (files_dir / fname).write_bytes(raw)
                rel = os.path.relpath(files_dir / fname, out.parent).replace(os.sep, "/")
                src = f'"{rel}"'
            else:
                src = '"data:font/woff2;base64,' + base64.b64encode(raw).decode() + '"'
            css.append(face_css(family, wcss, style, src, urange if len(subsets) > 1 else None))
            report.append(f"  {family} {wcss} {style} ({sub}): {len(raw):,} bytes")

    head = ["/* Fonts for this page, written by miracle-artifact-design/scripts/fonts.py.",
            "   Open-licence families from the @fontsource packages. Link this file before style.css. */"]
    if offline_hit and not css:
        head.append("/* The registry was unreachable and the cache was empty: no font is embedded.")
        head.append("   The page uses the system stacks named in --head, --body and --mono. */")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(head) + "\n" + "".join(css), encoding="utf-8")

    embedded = total if files_dir else (total * 4 + 2) // 3
    result = {
        "out": str(out), "files": len(css), "font_bytes": total, "page_bytes": embedded,
        "stacks": stacks, "roles": {r: stacks.get(fid, "") for r, fid in roles.items()},
        "offline": bool(offline_hit),
    }
    if a.json:
        print(json.dumps(result, indent=2))
    else:
        if offline_hit:
            print("FALLBACK: " + "; ".join(offline_hit) + ".")
            print("The page will use system fonts for those families. Run again when online for the real ones.")
        print(f"Wrote {out}: {len(css)} font file(s), {total:,} bytes of font, about {embedded:,} bytes added to the page.")
        print("\n".join(report))
        if total > WARN_TOTAL:
            print(f"WARNING: over {WARN_TOTAL // 1024} KB of fonts. Drop a weight, or use one variable file instead of three statics.")
        print("Put these in the token block of style.css (the stack after the name is the fallback):")
        if roles:
            for r, fid in roles.items():
                print(f"  --{'hand' if r == 'accent' else r}: {stacks[fid]};")
        else:
            for fid, st in stacks.items():
                print(f"  {fid}: {st}")
        print('In index.html, before style.css: <link rel="stylesheet" href="' + out.name + '">')
    if offline_hit and a.strict:
        return 3
    return 0


# ── list, pairings ──────────────────────────────────────────────────────────
def cmd_list(a) -> int:
    data = load_data()
    fams = [f for f in data["families"]
            if (not a.role or a.role in f["roles"]) and (not a.cls or f["class"] == a.cls)]
    if a.json:
        print(json.dumps(fams, indent=2))
        return 0
    print("Curated families (id: name, class, roles, weights). Fetch with: fonts.py get <id>:<weights>")
    for f in fams:
        w = "variable " + f"{f['wght'][0]}-{f['wght'][1]}" if f.get("wght") else ",".join(str(x) for x in f.get("weights", []))
        it = " +italic" if f.get("italic") else ""
        print(f"- {f['id']}: {f['name']} [{f['class']}; {'/'.join(f['roles'])}; {w}{it}]")
        print(f"    {f['for']}")
    print("\nNot in this list on purpose (seen on every default page): " + ", ".join(data["overused"]) + ".")
    return 0


def cmd_pairings(a) -> int:
    data = load_data()
    if a.json:
        print(json.dumps(data["pairings"], indent=2))
        return 0
    names = {f["id"]: f["name"] for f in data["families"]}
    print("Curated pairings. Fetch one with: fonts.py get --pairing <id> --out <work>/fonts.css")
    for p in data["pairings"]:
        parts = [f"head {names.get(p['head'], p['head'])} {p['weights'].get('head', '400')}",
                 f"body {names.get(p['body'], p['body'])} {p['weights'].get('body', '400')}"]
        for role in ("mono", "accent"):
            if p.get(role):
                parts.append(f"{role} {names.get(p[role], p[role])} {p['weights'].get(role, '400')}")
        print(f"- {p['id']}: " + "; ".join(parts))
        print(f"    {p['feel']}")
    return 0


# ── verify ──────────────────────────────────────────────────────────────────
def cmd_verify(a) -> int:
    data = load_data()
    cache = cache_dir(a.cache)
    want = set(a.ids)
    bad = 0
    for f in data["families"]:
        if want and f["id"] not in want:
            continue
        try:
            pkg = open_package(f["id"], False, cache, a.offline)
            weights = pkg.weights()
            got = pkg.font("latin", str(400 if 400 in weights else weights[0]), "normal")
            if got is None:
                raise Fail("no latin woff2 for its regular weight")
            rng = None
            vsize = None
            if isinstance(pkg.meta.get("variable"), dict):
                try:
                    vp = open_package(f["id"], True, cache, a.offline)
                    vf = vp.font("latin", "wght", "normal")
                    if vf:
                        rng, vsize = vp.wght_range(), len(vf[1])
                except Fail:
                    rng = None
            lic = (pkg.meta.get("license") or {}).get("type", "?")
            line = f"ok   {f['id']}: {pkg.family} {pkg.version}, {lic}, weights {weights}, italic {pkg.has_italic()}, regular {len(got[1]):,} B"
            if rng:
                line += f", variable wght {rng[0]}-{rng[1]} {vsize:,} B"
            print(line)
            if a.update:
                f["name"] = pkg.family
                f["weights"] = weights
                f["italic"] = pkg.has_italic()
                f["license"] = lic
                f["bytes"] = len(got[1])
                if rng:
                    f["wght"] = [rng[0], rng[1]]
                    f["var_bytes"] = vsize
                else:
                    f.pop("wght", None)
                    f.pop("var_bytes", None)
        except (Fail, Offline) as e:
            bad += 1
            print(f"FAIL {f['id']}: {e}")
    ids = {f["id"] for f in data["families"]}
    for p in data["pairings"]:
        for role in ("head", "body", "mono", "accent"):
            fid = p.get(role)
            if not fid:
                continue
            if fid not in ids:
                bad += 1
                print(f"FAIL pairing {p['id']}: {role} {fid} is not a curated family")
                continue
            fam = family_entry(data, fid)
            for w in p.get("weights", {}).get(role, "400").split(","):
                if w.startswith("var"):
                    if a.update or "wght" in fam:
                        if "wght" not in fam:
                            bad += 1
                            print(f"FAIL pairing {p['id']}: {fid} has no variable file")
                elif "weights" in fam:
                    if int(w.rstrip("i")) not in fam["weights"] or (w.endswith("i") and not fam.get("italic")):
                        bad += 1
                        print(f"FAIL pairing {p['id']}: {fid} has no {w}")
    if a.update and not want:
        data["verified"] = time.strftime("%Y-%m-%d")
        DATA.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Updated {DATA}")
    print(f"{'All families verified.' if not bad else str(bad) + ' problem(s).'}")
    return 1 if bad else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="fonts.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("get", help="fetch families and write a CSS file of @font-face rules")
    g.add_argument("spec", nargs="*", help='family:weights, for example fraunces:600 "source-serif-4:400,400i" archivo:var')
    g.add_argument("--pairing", help="a pairing id from: fonts.py pairings")
    g.add_argument("--out", required=True, help="the CSS file to write, for example <work>/fonts.css")
    g.add_argument("--files", metavar="DIR", help="write woff2 files here and link them by relative url() instead of data: URIs (the bundler inlines them)")
    g.add_argument("--subsets", default="latin", help="comma list; default latin (covers Western European accents). Add latin-ext for Polish, Czech, Turkish and so on")
    g.add_argument("--cache", help="cache folder (default: ~/.cache/miracle-fonts, or MIRACLE_FONT_CACHE)")
    g.add_argument("--offline", action="store_true", help="use only the cache")
    g.add_argument("--strict", action="store_true", help="exit 3 when a family could not be embedded")
    g.add_argument("--json", action="store_true")
    g.set_defaults(fn=cmd_get)

    l = sub.add_parser("list", help="curated families and what each is good for")
    l.add_argument("--role", choices=["display", "text", "mono", "accent"])
    l.add_argument("--class", dest="cls", choices=sorted(FALLBACK))
    l.add_argument("--json", action="store_true")
    l.set_defaults(fn=cmd_list)

    p = sub.add_parser("pairings", help="curated head + body + mono sets")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_pairings)

    v = sub.add_parser("verify", help="fetch every curated family and check it has what the list says")
    v.add_argument("ids", nargs="*", help="only these family ids")
    v.add_argument("--update", action="store_true", help="write what was found (weights, sizes) back to typefaces.json")
    v.add_argument("--cache")
    v.add_argument("--offline", action="store_true")
    v.set_defaults(fn=cmd_verify)

    a = ap.parse_args(argv)
    try:
        return a.fn(a)
    except Fail as e:
        print(f"fonts.py: {e}", file=sys.stderr)
        return 2
    except Offline as e:
        print(f"fonts.py: {e}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
