#!/usr/bin/env python3
"""Turn a working folder into one self-contained HTML page. Used by miracle.py; standard library only."""
from __future__ import annotations

import base64
import mimetypes
import re
from pathlib import Path
from urllib.parse import unquote

MAX_HTML = 2 * 1024 * 1024
TYPES = {".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".webp": "image/webp",
         ".avif": "image/avif", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".mp4": "video/mp4"}


class BundleError(Exception):
    pass


def _local(root: Path, base: Path, ref: str) -> Path | None:
    """The file a relative reference points at, or None when it is not a local reference."""
    ref = ref.strip()
    if not ref or ref.startswith(("#", "//")) or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", ref):
        return None
    clean = unquote(re.split(r"[?#]", ref, maxsplit=1)[0])
    path = ((root if clean.startswith("/") else base) / clean.lstrip("/")).resolve()
    if not path.is_relative_to(root.resolve()):
        raise BundleError(f'"{ref}" points outside the working folder. Copy the file in and link it by name.')
    if not path.is_file():
        raise BundleError(f'"{ref}" is linked but there is no such file in the working folder.')
    return path


def _data_uri(path: Path) -> str:
    kind = TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return f"data:{kind};base64,{base64.b64encode(path.read_bytes()).decode('ascii')}"


def _css(root: Path, path: Path, seen: tuple[Path, ...] = ()) -> str:
    if path in seen:
        raise BundleError(f"{path.name} imports itself.")
    return _css_text(root, path.parent, path.read_text(encoding="utf-8"), (*seen, path))


def _css_text(root: Path, base: Path, css: str, seen: tuple[Path, ...] = ()) -> str:
    def imported(m: re.Match[str]) -> str:
        target = _local(root, base, m.group(1) or m.group(2))
        if target is None:
            return m.group(0)
        media = m.group(3).strip()
        inner = _css(root, target, seen)
        return f"@media {media} {{\n{inner}\n}}" if media else inner

    css = re.sub(r"""@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?([^;]*);""", imported, css)

    def url(m: re.Match[str]) -> str:
        target = _local(root, base, m.group(1) or m.group(2) or m.group(3) or "")
        return m.group(0) if target is None else f'url("{_data_uri(target)}")'

    return re.sub(r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)""", url, css)


def _attr(tag: str, name: str) -> str | None:
    m = re.search(rf"""\s{name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""", tag, re.I)
    return None if m is None else next(g for g in m.groups() if g is not None)


def _drop(tag: str, name: str) -> str:
    return re.sub(rf"""\s{name}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", "", tag, count=1, flags=re.I)


def bundle(folder: str | Path) -> str:
    root = Path(folder)
    index = root / "index.html"
    if not index.is_file():
        raise BundleError(f"No index.html in {root}. Start with: miracle.py new {root} --title \"...\"")
    html = index.read_text(encoding="utf-8")
    kept: list[str] = []

    def keep(text: str) -> str:
        kept.append(text)
        return f"\x00{len(kept) - 1}\x00"

    # Comments and inline scripts are set aside first, so a tag written inside one is not taken for markup.
    html = re.sub(r"<!--.*?-->", "", html, flags=re.S)

    def script(m: re.Match[str]) -> str:
        opening, body = m.group(1), m.group(2)
        src = _attr(opening, "src")
        if src is None:
            return keep(m.group(0))
        path = _local(root, root, src)
        if path is None:
            raise BundleError(f'<script src="{src[:80]}"> is outside the page and will be refused. Download it into the folder and link the file.')
        code = re.sub(r"</(script)", r"<\\/\1", path.read_text(encoding="utf-8"), flags=re.I)
        tag = _drop(opening, "src")
        # An inline classic script ignores defer and async. A module is deferred as it is; a deferred classic
        # script waits for the document the way it would have from a file.
        if re.search(r"\sdefer\b", tag, re.I) and (_attr(tag, "type") or "") != "module":
            code = "document.addEventListener('DOMContentLoaded',function(){\n" + code + "\n});"
        tag = re.sub(r"""\s(?:defer|async)(?:\s*=\s*(?:"[^"]*"|'[^']*'))?(?=[\s>])""", "", tag, flags=re.I)
        return keep(f"{tag}\n{code}\n</script>")

    html = re.sub(r"(<script\b[^>]*>)(.*?)</script\s*>", script, html, flags=re.S | re.I)

    def style(m: re.Match[str]) -> str:
        return keep(f"{m.group(1)}{_css_text(root, root, m.group(2))}</style>")

    html = re.sub(r"(<style\b[^>]*>)(.*?)</style\s*>", style, html, flags=re.S | re.I)

    def link(m: re.Match[str]) -> str:
        tag = m.group(0)
        rel, href = (_attr(tag, "rel") or "").lower(), _attr(tag, "href")
        if not href:
            return tag
        path = _local(root, root, href)
        if "stylesheet" in rel.split():
            if path is None:
                raise BundleError(f'<link href="{href[:80]}"> is outside the page and will not load. For typefaces use fonts.py in miracle-artifact-design.')
            media = _attr(tag, "media")
            css = re.sub(r"</(style)", r"<\\/\1", _css(root, path), flags=re.I)
            opening = f'<style media="{media}">' if media else "<style>"
            return keep(f"{opening}\n{css}\n</style>")
        if "icon" in rel.split() and path is not None:
            return tag.replace(href, _data_uri(path))
        return "" if rel in ("preload", "prefetch", "modulepreload", "preconnect", "dns-prefetch") else tag

    html = re.sub(r"<link\b[^>]*>", link, html, flags=re.I)

    def media_tag(m: re.Match[str]) -> str:
        tag = m.group(0)
        for name in ("src", "poster", "href", "xlink:href"):
            if name.endswith("href") and not re.match(r"<image\b", tag, re.I):
                continue
            ref = _attr(tag, name)
            path = _local(root, root, ref) if ref else None
            if path is not None:
                tag = _drop(tag, name)
                end = "/>" if tag.endswith("/>") else ">"
                tag = f'{tag[: -len(end)]} {name}="{_data_uri(path)}"{end}'
        if _attr(tag, "srcset"):
            tag = _drop(tag, "srcset")  # one embedded picture is enough
        return tag

    html = re.sub(r"<(?:img|image|source|video|audio|track)\b[^>]*>", media_tag, html, flags=re.I)
    html = re.sub(r"""(\sstyle\s*=\s*)("[^"]*"|'[^']*')""",
                  lambda m: m.group(1) + m.group(2) if "url(" not in m.group(2) else
                  m.group(1) + "'" + _css_text(root, root, m.group(2)[1:-1]).replace("'", "&#39;") + "'", html, flags=re.I)
    # A page kept in pieces may hold a kept piece inside another (a style in a noscript), so unwrap until done.
    while "\x00" in html:
        html = re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m.group(1))], html)
    size = len(html.encode("utf-8"))
    if size > MAX_HTML:
        raise BundleError(f"The page is {size / 1048576:.1f} MB with everything inlined; the hub takes 2 MB. "
                          "Shrink the pictures (WebP, at most 1600px wide), use fewer font weights, or move data to data/<name>.json.")
    return html
