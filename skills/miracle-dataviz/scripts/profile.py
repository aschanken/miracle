#!/usr/bin/env python3
"""Profile a data file, recommend chart forms with ready viz.js specs, and shape data for an artifact.

Reads CSV, TSV, JSON, JSONL or a SQLite table/query (opened read-only). Standard library only.

  profile.py sales.csv                              report: columns, problems, facts, recommended forms
  profile.py home.db                                list the tables in a SQLite file
  profile.py home.db --table readings               profile one table
  profile.py home.db --query "SELECT day, kwh FROM readings WHERE kwh > 0"
  profile.py sales.csv --json                       the same report as JSON
  profile.py sales.csv --out WORK                   write cleaned rows to WORK/data/sales.json
  profile.py sales.csv --resample month --agg sum:amount --out WORK --name monthly
  profile.py sales.csv --group region --agg sum:amount --top 6 --out WORK --name by_region
  profile.py sales.csv --group region,channel --agg sum:amount --pivot channel --out WORK --name region_channel
  profile.py sales.csv --bin amount:12 --out WORK --name amount_bins

Shaping options run in this order: --where, --resample/--group with --agg (and --top), --pivot, --bin,
--select, --sort, --limit. With --out the result is written to WORK/data/NAME.json and profiled again, so the
recommended specs point at the dataset by name.
"""
import argparse
import csv
import datetime as dt
import json
import math
import os
import re
import sqlite3
import statistics
import sys
from collections import Counter, OrderedDict

MISSING = {'', 'na', 'n/a', 'nan', 'null', 'none', 'nil', '-', '--', '?', '#n/a', 'undefined', 'tbd', 'unknown'}
MONTHS = {m: i + 1 for i, m in enumerate(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'])}
MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
SCRIPT = os.path.abspath(__file__)


def die(msg):
    print('profile.py: ' + msg, file=sys.stderr)
    sys.exit(2)


# ------------------------------------------------------------------ loading
def load(path, table=None, query=None):
    """Return (rows as list of dicts with raw values, description, extra info)."""
    if not os.path.exists(path):
        die(f'no such file: {path}')
    with open(path, 'rb') as fh:
        head = fh.read(16)
    ext = os.path.splitext(path)[1].lower()
    if head.startswith(b'SQLite format 3') or ext in ('.db', '.sqlite', '.sqlite3'):
        return load_sqlite(path, table, query)
    if table or query:
        die('--table and --query only apply to a SQLite file.')
    raw = open(path, 'rb').read()
    try:
        text = raw.decode('utf-8-sig')
        enc = 'UTF-8'
    except UnicodeDecodeError:
        text = raw.decode('latin-1')
        enc = 'Latin-1 (not valid UTF-8)'
    lead = text.lstrip()[:1]
    if ext in ('.jsonl', '.ndjson') or (ext not in ('.csv', '.tsv', '.txt') and lead == '{' and '\n{' in text.strip()[:100000] and not is_json(text)):
        rows = []
        for n, line in enumerate(text.splitlines(), 1):
            if not line.strip():
                continue
            try:
                rows.append(json.loads(line))
            except ValueError as e:
                die(f'line {n} of {path} is not valid JSON: {e}')
        return flatten_rows(rows), f'JSONL, {enc}', {}
    if ext == '.json' or (lead in '[{' and ext not in ('.csv', '.tsv', '.txt')):
        try:
            data = json.loads(text)
        except ValueError as e:
            die(f'{path} is not valid JSON: {e}')
        rows, where = rows_from_json(data)
        return flatten_rows(rows), 'JSON' + (f', rows under "{where}"' if where else ''), {}
    return load_delimited(text, ext, enc)


def is_json(text):
    try:
        json.loads(text)
        return True
    except ValueError:
        return False


def rows_from_json(data):
    if isinstance(data, list):
        if data and all(isinstance(r, list) for r in data) and all(isinstance(h, str) for h in data[0]):
            return [dict(zip(data[0], r)) for r in data[1:]], ''
        if all(not isinstance(r, (dict, list)) for r in data):
            return [{'index': i + 1, 'value': v} for i, v in enumerate(data)], ''
        return [r for r in data if isinstance(r, dict)], ''
    if isinstance(data, dict):
        if isinstance(data.get('columns'), list) and isinstance(data.get('rows'), list) and data['rows'] and isinstance(data['rows'][0], list):
            return [dict(zip(data['columns'], r)) for r in data['rows']], 'rows'
        best = None
        for k, v in data.items():
            if isinstance(v, list) and v and all(isinstance(r, dict) for r in v[:20]) and (best is None or len(v) > len(data[best])):
                best = k
        if best:
            return data[best], best
        if data and all(not isinstance(v, (dict, list)) for v in data.values()):
            return [{'key': k, 'value': v} for k, v in data.items()], ''
    die('the JSON holds no list of row objects. Expected [ {..}, {..} ] or an object with such a list in it.')


def flatten_rows(rows):
    out = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        flat = OrderedDict()
        for k, v in r.items():
            if isinstance(v, dict):
                for k2, v2 in v.items():
                    flat[f'{k}.{k2}'] = json.dumps(v2) if isinstance(v2, (dict, list)) else v2
            elif isinstance(v, list):
                flat[str(k)] = json.dumps(v)
            else:
                flat[str(k)] = v
        out.append(flat)
    return out


def load_delimited(text, ext, enc):
    sample = text[:20000]
    delim = '\t' if ext == '.tsv' else None
    if delim is None:
        counts = {d: sample.count(d) for d in [',', '\t', ';', '|']}
        try:
            delim = csv.Sniffer().sniff(sample, delimiters=',\t;|').delimiter
        except csv.Error:
            delim = max(counts, key=counts.get) if any(counts.values()) else ','
    table = [r for r in csv.reader(text.splitlines(), delimiter=delim) if any(c.strip() for c in r)]
    if not table:
        return [], 'empty file', {}
    extra = {}
    # Skip title lines above the real header: the header is the first row as wide as the widest rows.
    width = Counter(len(r) for r in table).most_common(1)[0][0]
    full = lambda r: len(r) >= width and all(c.strip() for c in r[:width])
    start = next((i for i, r in enumerate(table[:15]) if full(r) and all(parse_number(c) is None for c in r[:width])), None)
    if start is None:
        start = next((i for i, r in enumerate(table[:15]) if len(r) >= width), 0)
    if start:
        extra['skipped_lines'] = start
    header, body = table[start], table[start + 1:]
    looks_like_data = all(parse_number(c) is not None for c in header if c.strip()) and any(c.strip() for c in header)
    if looks_like_data:
        body = [header] + body
        header = [f'col_{i + 1}' for i in range(len(header))]
        extra['no_header'] = True
    names, seen = [], Counter()
    for i, h in enumerate(header):
        h = h.strip() or f'col_{i + 1}'
        seen[h] += 1
        names.append(h if seen[h] == 1 else f'{h}_{seen[h]}')
    ragged = sum(1 for r in body if len(r) != len(names))
    if ragged:
        extra['ragged_rows'] = ragged
    rows = [OrderedDict((n, (r[i] if i < len(r) else '')) for i, n in enumerate(names)) for r in body]
    kind = {',': 'CSV, comma', '\t': 'TSV, tab', ';': 'CSV, semicolon', '|': 'CSV, pipe'}[delim]
    return rows, f'{kind}, {enc}', extra


def load_sqlite(path, table, query):
    uri = 'file:' + os.path.abspath(path).replace('\\', '/').replace('?', '%3f').replace('#', '%23') + '?mode=ro'
    try:
        con = sqlite3.connect(uri, uri=True)
        con.execute('PRAGMA query_only = ON')
        tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    except sqlite3.Error as e:
        die(f'cannot open {path} as SQLite: {e}')
    if not table and not query:
        print(f'SOURCE  {path} (SQLite, opened read-only)  {len(tables)} tables')
        for t in tables:
            n = con.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
            cols = [f'{r[1]} {r[2] or ""}'.strip() for r in con.execute(f'PRAGMA table_info("{t}")')]
            print(f'  {t}  {n:,} rows: ' + ', '.join(cols))
        print('\nNext: add --table NAME to profile one table, or --query "SELECT ..." to profile a query.')
        sys.exit(0)
    if table and table not in tables:
        die(f'no table "{table}" in {path}. Tables: ' + ', '.join(tables) + '.')
    sql = query or f'SELECT * FROM "{table}"'
    if not re.match(r'\s*(select|with)\b', sql, re.I):
        die('--query must be a SELECT (the file is opened read-only).')
    try:
        cur = con.execute(sql)
        names = [d[0] for d in cur.description]
        rows = [OrderedDict(zip(names, r)) for r in cur.fetchall()]
    except sqlite3.Error as e:
        die(f'the query failed: {e}')
    finally:
        con.close()
    for r in rows:
        for k, v in r.items():
            if isinstance(v, bytes):
                r[k] = f'<{len(v)} bytes>'
    return rows, 'SQLite, read-only, ' + (f'table {table}' if table else 'query'), {}


# ------------------------------------------------------------------ parsing values
NUM_RE = re.compile(r'^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$')


def parse_number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return None if isinstance(v, float) and (math.isnan(v) or math.isinf(v)) else v
    if not isinstance(v, str):
        return None
    s = v.strip()
    neg = s.startswith('(') and s.endswith(')')
    s = s.strip('()').replace('\u2212', '-').replace(' ', '').replace('\u00a0', '')
    s = re.sub(r'^([-+]?)[$€£¥]', r'\1', s).rstrip('%')
    if not s or s in '+-' or not NUM_RE.match(s) or not re.search(r'\d', s):
        return None
    try:
        n = float(s.replace(',', ''))
    except ValueError:
        return None
    if neg:
        n = -n
    return int(n) if n == int(n) and abs(n) < 1e15 and not re.search(r'[.eE]', s) else n


DATE_PATTERNS = [
    ('iso', re.compile(r'^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$')),
    ('ymd/', re.compile(r'^(\d{4})/(\d{1,2})/(\d{1,2})$')),
    ('ym', re.compile(r'^(\d{4})-(\d{1,2})$')),
    ('yq', re.compile(r'^(\d{4})[- ]?Q([1-4])$', re.I)),
    ('slash', re.compile(r'^(\d{1,2})/(\d{1,2})/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$')),
    ('dot', re.compile(r'^(\d{1,2})\.(\d{1,2})\.(\d{4})$')),
    ('mon d y', re.compile(r'^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$')),
    ('d mon y', re.compile(r'^(\d{1,2})[ -]([A-Za-z]{3,9})\.?[ -](\d{2,4})$')),
    ('mon y', re.compile(r'^([A-Za-z]{3,9})\.?[ -](\d{4})$')),
]


def parse_date(v, day_first=False):
    """Return (datetime, has_time) or None."""
    if isinstance(v, (dt.datetime, dt.date)):
        return (v if isinstance(v, dt.datetime) else dt.datetime(v.year, v.month, v.day)), isinstance(v, dt.datetime)
    if not isinstance(v, str):
        return None
    s = v.strip()
    if len(s) < 6 or len(s) > 35:
        return None
    for name, rx in DATE_PATTERNS:
        m = rx.match(s)
        if not m:
            continue
        g = m.groups()
        try:
            if name == 'iso':
                return dt.datetime(int(g[0]), int(g[1]), int(g[2]), int(g[3] or 0), int(g[4] or 0), int(g[5] or 0)), g[3] is not None
            if name == 'ymd/':
                return dt.datetime(int(g[0]), int(g[1]), int(g[2])), False
            if name == 'ym':
                return dt.datetime(int(g[0]), int(g[1]), 1), False
            if name == 'yq':
                return dt.datetime(int(g[0]), (int(g[1]) - 1) * 3 + 1, 1), False
            if name == 'slash':
                a, b, y = int(g[0]), int(g[1]), int(g[2])
                y += 2000 if y < 70 else 1900 if y < 100 else 0
                d, mth = (a, b) if day_first else (b, a)
                return dt.datetime(y, mth, d, int(g[3] or 0), int(g[4] or 0), int(g[5] or 0)), g[3] is not None
            if name == 'dot':
                return dt.datetime(int(g[2]), int(g[1]), int(g[0])), False
            if name == 'mon d y':
                return dt.datetime(int(g[2]), MONTHS[g[0][:3].lower()], int(g[1])), False
            if name == 'd mon y':
                y = int(g[2])
                y += 2000 if y < 70 else 1900 if y < 100 else 0
                return dt.datetime(y, MONTHS[g[1][:3].lower()], int(g[0])), False
            if name == 'mon y':
                return dt.datetime(int(g[1]), MONTHS[g[0][:3].lower()], 1), False
        except (ValueError, KeyError):
            return None
    return None


def is_missing(v):
    return v is None or (isinstance(v, float) and math.isnan(v)) or (isinstance(v, str) and v.strip().lower() in MISSING)


def iso(d, has_time):
    return d.strftime('%Y-%m-%dT%H:%M:%S') if has_time else d.strftime('%Y-%m-%d')


def fmt(n, digits=None):
    """A number for a sentence: thousands separators, no noise decimals."""
    if n is None:
        return 'none'
    if isinstance(n, float) and n == int(n) and abs(n) < 1e15:
        n = int(n)
    if isinstance(n, int):
        return f'{n:,}'
    a = abs(n)
    d = digits if digits is not None else (0 if a >= 1000 else 1 if a >= 100 else 2 if a >= 1 else 3)
    s = f'{n:,.{d}f}'
    return s.rstrip('0').rstrip('.') if '.' in s else s


def pct(x):
    return f'{x * 100:.0f}%' if abs(x) >= 0.1 or x == 0 else f'{x * 100:.1f}%'


def pretty(name):
    t = re.sub(r'[_\-.]+', ' ', str(name)).strip()
    return t[:1].upper() + t[1:]


def slug(name):
    s = re.sub(r'[^a-z0-9]+', '_', str(name).lower()).strip('_')
    return s or 'data'


# ------------------------------------------------------------------ profiling
class Column:
    def __init__(self, name):
        self.name = name
        self.type = 'text'        # number | date | bool | text
        self.role = 'text'        # measure | time | category | id | text | constant | empty
        self.values = []          # cleaned, None for missing
        self.missing = 0
        self.bad = []             # raw values that did not fit the column's type
        self.notes = []
        self.has_time = False
        self.grain = None
        self.stats = {}


def profile_columns(rows):
    names = []
    for r in rows[:2000]:
        for k in r:
            if k not in names:
                names.append(k)
    cols = []
    n = len(rows)
    for name in names:
        c = Column(name)
        raw = [r.get(name) for r in rows]
        present = [v for v in raw if not is_missing(v)]
        c.missing = n - len(present)
        nums = [parse_number(v) for v in present]
        n_num = sum(v is not None for v in nums)
        slash = [re.match(r'^(\d{1,2})/(\d{1,2})/', v.strip()) for v in present if isinstance(v, str)]
        slash = [m for m in slash if m]
        day_first = any(int(m.group(1)) > 12 for m in slash) and not any(int(m.group(2)) > 12 for m in slash)
        dates = [parse_date(v, day_first) for v in present]
        n_date = sum(v is not None for v in dates)
        bools = [str(v).strip().lower() in ('true', 'false', 'yes', 'no', 'y', 'n') or isinstance(v, bool) for v in present]
        lower = name.lower()
        if not present:
            c.role = 'empty'
            c.values = [None] * n
        elif n_date >= 0.9 * len(present) and n_date > n_num:
            c.type = 'date'
            c.has_time = any(d and d[1] and (d[0].hour or d[0].minute or d[0].second) for d in dates)
            it = iter(dates)
            c.values = [None if is_missing(v) else (lambda d: d[0] if d else None)(next(it)) for v in raw]
            c.bad = [present[i] for i, d in enumerate(dates) if d is None]
            if slash and not day_first and not any(int(m.group(2)) > 12 for m in slash):
                c.notes.append('dates like 03/04/2025 are ambiguous; read as month/day/year')
            if any(isinstance(v, str) and re.search(r'(Z|[+-]\d{2}:?\d{2})$', v.strip()) for v in present[:50]):
                c.notes.append('time zone suffixes were dropped; times are kept as written')
        elif n_num >= 0.9 * len(present):
            c.type = 'number'
            it = iter(nums)
            c.values = [None if is_missing(v) else next(it) for v in raw]
            c.bad = [present[i] for i, v in enumerate(nums) if v is None]
            if any(isinstance(v, str) for v in present):
                marks = set(re.sub(r'[\d.,\s()+\-eE]', '', v) for v in present if isinstance(v, str)) - {''}
                if marks:
                    c.notes.append('stored as text with ' + ' '.join(sorted(marks)[:4]) + '; parsed to numbers')
                    if '%' in marks:
                        c.stats['percent'] = True
                    cur = [m for m in marks if m in '$€£¥']
                    if cur:
                        c.stats['currency'] = cur[0]
            # Epoch seconds or milliseconds in a column named like a timestamp.
            good = [v for v in c.values if v is not None]
            if re.search(r'(time|_at$|^ts$|timestamp|epoch|date)', lower) and good and all(9e8 < v < 2.2e9 or 9e11 < v < 2.2e12 for v in good):
                c.type, c.has_time = 'date', True
                c.values = [None if v is None else dt.datetime.fromtimestamp(v / 1000 if v > 1e11 else v, dt.timezone.utc).replace(tzinfo=None) for v in c.values]
                c.notes.append('epoch timestamps, read as UTC')
        elif all(bools):
            c.type = 'bool'
            c.values = [None if is_missing(v) else (v if isinstance(v, bool) else str(v).strip().lower() in ('true', 'yes', 'y')) for v in raw]
        else:
            c.values = [None if is_missing(v) else (v.strip() if isinstance(v, str) else str(v)) for v in raw]
            if n_num >= 0.6 * len(present):
                c.notes.append(f'{n_num} of {len(present)} values are numbers, the rest are text, so the column is treated as text')
        good = [v for v in c.values if v is not None]
        distinct = len(set(good))
        c.stats['distinct'] = distinct
        if c.role == 'empty':
            pass
        elif distinct == 1 and n > 1 and not c.missing:
            c.role = 'constant'
        elif distinct == 1 and n > 1:
            c.role = 'flag'       # one value or nothing: a marker on some rows
        elif c.type == 'date':
            c.role = 'time'
            describe_dates(c, good)
        elif c.type == 'number':
            ints = all(isinstance(v, int) for v in good)
            idish = re.search(r'(^id$|_id$|^id_|^key$|uuid|^index$|^row$|zip|postcode|phone)', lower)
            if ints and (idish or (distinct == len(good) and len(good) > 20 and sorted(good) == list(range(min(good), min(good) + len(good))))):
                c.role = 'id'
            elif ints and re.search(r'(^|_)(year|yr)($|_)', lower) and all(1500 <= v <= 2200 for v in good):
                c.role = 'time'
                c.grain = 'year'
                c.stats.update(min=min(good), max=max(good), year_numbers=True)
            else:
                c.role = 'measure'
                describe_numbers(c, good)
        elif c.type == 'bool':
            c.role = 'category'
            c.stats['top'] = Counter(str(v).lower() for v in good).most_common(2)
        else:
            counts = Counter(good)
            c.stats['top'] = counts.most_common(6)
            longest = max(len(v) for v in good)
            folded = Counter(re.sub(r'\s+', ' ', v).strip().lower() for v in counts)
            variants = sum(1 for k, v in folded.items() if v > 1)
            if variants:
                ex = next(k for k, v in folded.items() if v > 1)
                same = [v for v in counts if re.sub(r'\s+', ' ', v).strip().lower() == ex]
                c.notes.append(f'{variants} value{" differs" if variants == 1 else "s differ"} only by case or spacing (for example {", ".join(repr(s) for s in same[:3])}); they count as different categories until cleaned')
            if distinct == len(good) and len(good) > 12 and (longest > 24 or re.search(r'(id|uuid|guid|email|url|hash)$', lower)):
                c.role = 'id'
            elif distinct == len(good) and len(good) > 1:
                c.role = 'label'      # one name per row: labels the rows
            elif distinct <= 60 or distinct <= 0.5 * len(good):
                c.role = 'category' if longest <= 60 else 'text'
            else:
                c.role = 'text'
        cols.append(c)
    return cols


def describe_numbers(c, good):
    s = sorted(good)
    q1, med, q3 = quantile(s, 0.25), quantile(s, 0.5), quantile(s, 0.75)
    iqr = q3 - q1
    lo_f, hi_f = q1 - 2.2 * iqr, q3 + 2.2 * iqr
    low = [v for v in s if v < lo_f]
    high = [v for v in s if v > hi_f]
    c.stats.update(min=s[0], max=s[-1], mean=statistics.fmean(s), median=med, q1=q1, q3=q3, sum=sum(s),
                   zeros=sum(1 for v in s if v == 0), negatives=sum(1 for v in s if v < 0),
                   outliers_low=low, outliers_high=high, integers=all(isinstance(v, int) for v in s))
    if len(s) > 1:
        c.stats['stdev'] = statistics.pstdev(s)
    # Strong right skew: a few values dwarf the rest. A log scale or a split is worth considering.
    if s[0] > 0 and med > 0 and s[-1] / med > 20 and len(s) >= 8:
        c.stats['skewed'] = True


def quantile(s, q):
    if not s:
        return None
    p = (len(s) - 1) * q
    i = int(math.floor(p))
    j = min(i + 1, len(s) - 1)
    return s[i] + (s[j] - s[i]) * (p - i)


GRAINS = [('minute', 0, 3000), ('hour', 3000, 72000), ('day', 72000, 1.6 * 86400), ('week', 6 * 86400, 8 * 86400),
          ('month', 27 * 86400, 32 * 86400), ('quarter', 88 * 86400, 93 * 86400), ('year', 360 * 86400, 370 * 86400)]


def describe_dates(c, good):
    s = sorted(set(good))
    c.stats.update(min=s[0], max=s[-1], repeated=len(good) - len(s), sorted=good == sorted(good))
    if len(s) < 2:
        return
    deltas = sorted((b - a).total_seconds() for a, b in zip(s, s[1:]))
    med = deltas[len(deltas) // 2]
    c.grain = next((g for g, lo, hi in GRAINS if lo <= med <= hi), 'irregular')
    if c.grain in ('day', 'week', 'month', 'quarter', 'year'):
        expected = list(periods(s[0], s[-1], c.grain))
        have = set(period_start(d, c.grain) for d in s)
        gaps = [p for p in expected if p not in have]
        c.stats['gaps'] = gaps


def period_start(d, grain):
    if grain == 'year':
        return dt.datetime(d.year, 1, 1)
    if grain == 'quarter':
        return dt.datetime(d.year, (d.month - 1) // 3 * 3 + 1, 1)
    if grain == 'month':
        return dt.datetime(d.year, d.month, 1)
    if grain == 'week':
        d0 = dt.datetime(d.year, d.month, d.day)
        return d0 - dt.timedelta(days=d0.weekday())
    if grain == 'hour':
        return dt.datetime(d.year, d.month, d.day, d.hour)
    return dt.datetime(d.year, d.month, d.day)


def periods(a, b, grain):
    p, end = period_start(a, grain), period_start(b, grain)
    while p <= end:
        yield p
        if grain == 'year':
            p = dt.datetime(p.year + 1, 1, 1)
        elif grain == 'quarter':
            m = p.month + 3
            p = dt.datetime(p.year + (m > 12), (m - 1) % 12 + 1, 1)
        elif grain == 'month':
            p = dt.datetime(p.year + (p.month == 12), p.month % 12 + 1, 1)
        elif grain == 'week':
            p += dt.timedelta(days=7)
        elif grain == 'hour':
            p += dt.timedelta(hours=1)
        else:
            p += dt.timedelta(days=1)


def show_date(d, grain=None, has_time=False):
    if grain == 'year':
        return str(d.year)
    if grain in ('month', 'quarter'):
        return f'{MON[d.month - 1]} {d.year}'
    if has_time and grain in ('hour', 'minute'):
        return f'{MON[d.month - 1]} {d.day}, {d.year} {d:%H:%M}'
    return f'{MON[d.month - 1]} {d.day}, {d.year}'


def clean_rows(cols, n):
    """Typed rows ready for JSON: numbers as numbers, dates as ISO strings, missing as null."""
    out = []
    for i in range(n):
        row = OrderedDict()
        for c in cols:
            v = c.values[i]
            row[c.name] = iso(v, c.has_time) if isinstance(v, dt.datetime) else v
        out.append(row)
    return out


def pearson(xs, ys):
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    if len(pairs) < 8:
        return None
    mx = sum(p[0] for p in pairs) / len(pairs)
    my = sum(p[1] for p in pairs) / len(pairs)
    sxx = sum((p[0] - mx) ** 2 for p in pairs)
    syy = sum((p[1] - my) ** 2 for p in pairs)
    if not sxx or not syy:
        return None
    return sum((p[0] - mx) * (p[1] - my) for p in pairs) / math.sqrt(sxx * syy)


# ------------------------------------------------------------------ report
def analyse(rows, name, source_note='', extra=None, shape_hint=None):
    """Profile rows and return the whole report as a dict."""
    extra = extra or {}
    n = len(rows)
    cols = profile_columns(rows)
    by = {c.name: c for c in cols}
    problems, facts = [], []
    if extra.get('skipped_lines'):
        problems.append(f'{extra["skipped_lines"]} line(s) above the header row were skipped as titles or notes.')
    if extra.get('no_header'):
        problems.append('The first row looks like data, not a header, so columns are named col_1, col_2 and so on.')
    if extra.get('ragged_rows'):
        problems.append(f'{extra["ragged_rows"]} row(s) have a different number of fields from the header; short rows were padded, extra fields dropped. A common cause is an unquoted comma inside a value such as $1,850.00: check those rows.')
    if n == 0:
        problems.append('There are no rows. Nothing can be charted; show an empty state that says what will appear here.')
    keys = [json.dumps([r.get(c.name) for c in cols], default=str, sort_keys=True) for r in rows]
    dupes = n - len(set(keys))
    if dupes:
        problems.append(f'{dupes} row(s) are exact duplicates of another row. Decide whether they are real repeats before summing.')
    if 0 < n < 5:
        problems.append(f'Only {n} row(s). A sentence, a stat tile or a small table will say this better than a chart.')
    for c in cols:
        if c.role == 'empty':
            problems.append(f'{c.name}: every value is missing. Drop the column.')
            continue
        if c.role == 'constant':
            problems.append(f'{c.name}: the same value in every row ({short(next(v for v in c.values if v is not None))}). It cannot be charted; say it in the subtitle.')
        if c.missing and c.role != 'flag':
            problems.append(f'{c.name}: {c.missing:,} missing ({pct(c.missing / n)}). Show the gap; do not fill it in or treat it as zero.')
        if c.bad:
            ex = ', '.join(repr(short(v)) for v in list(dict.fromkeys(map(str, c.bad)))[:3])
            problems.append(f'{c.name}: {len(c.bad)} value(s) are not a {c.type} (for example {ex}); they are treated as missing.')
        for note in c.notes:
            problems.append(f'{c.name}: {note}.')
        st = c.stats
        if c.role == 'measure':
            hi, lo = st['outliers_high'], st['outliers_low']
            if hi or lo:
                bits = []
                if hi:
                    bits.append(f'{len(hi)} unusually high (largest {fmt(hi[-1])}, typical values run {fmt(st["q1"])} to {fmt(st["q3"])})')
                if lo:
                    bits.append(f'{len(lo)} unusually low (smallest {fmt(lo[0])})')
                problems.append(f'{c.name}: ' + ' and '.join(bits) + '. Check whether they are errors; if real, they are often the story.')
            if st.get('skewed'):
                problems.append(f'{c.name}: heavily skewed (largest is {fmt(st["max"] / st["median"], 0)} times the median). On a linear axis the small values vanish: use log: "y", or show the top few and fold the rest.')
            if st['negatives'] and st['negatives'] < len([v for v in c.values if v is not None]):
                problems.append(f'{c.name}: {st["negatives"]} negative value(s). Parts-of-a-whole forms (waffle, treemap, stacked) cannot show them.')
        if c.role == 'time':
            if st.get('repeated'):
                pass   # many rows per date is handled in the recommendations
            gaps = st.get('gaps') or []
            if gaps:
                first = ', '.join(show_date(g, c.grain) for g in gaps[:3])
                problems.append(f'{c.name}: {len(gaps)} {c.grain}(s) have no row between {show_date(st["min"], c.grain)} and {show_date(st["max"], c.grain)} (first: {first}). A line should break there, not bridge it.')
            if st.get('sorted') is False:
                problems.append(f'{c.name}: rows are not in date order. viz.js sorts dates itself; a table does not.')
    measures = [c for c in cols if c.role == 'measure']
    times = [c for c in cols if c.role == 'time']
    cats = sorted([c for c in cols if c.role == 'category'], key=lambda c: (not 3 <= c.stats['distinct'] <= 20, -c.stats['distinct'] if 3 <= c.stats['distinct'] <= 20 else c.stats['distinct']))
    labels = [c for c in cols if c.role == 'label']
    recs = recommend(rows, cols, by, name, n, facts, shape_hint or {})
    return {
        'name': name, 'source': source_note, 'rows': n, 'columns': [column_json(c, n) for c in cols],
        'problems': problems, 'facts': facts, 'forms': recs,
        'roles': {'measures': [c.name for c in measures], 'time': [c.name for c in times], 'categories': [c.name for c in cats], 'labels': [c.name for c in labels]},
        '_cols': cols,
    }


def short(v, n=40):
    s = str(v)
    return s if len(s) <= n else s[:n - 1] + '…'


def column_json(c, n):
    st = c.stats
    out = {'name': c.name, 'type': c.type, 'role': c.role, 'missing': c.missing, 'distinct': st.get('distinct', 0)}
    if c.role == 'measure':
        out.update({k: st[k] for k in ('min', 'max', 'mean', 'median', 'q1', 'q3', 'sum', 'zeros', 'negatives')})
        out['outliers'] = len(st['outliers_low']) + len(st['outliers_high'])
    elif c.role == 'time' and 'min' in st:
        yr = st.get('year_numbers')
        out.update(min=st['min'] if yr else iso(st['min'], c.has_time), max=st['max'] if yr else iso(st['max'], c.has_time), grain=c.grain, gaps=len(st.get('gaps') or []))
    elif 'top' in st:
        out['top'] = [[str(k), v] for k, v in st['top']]
    return out


def column_line(c, n):
    st = c.stats
    if c.role == 'empty':
        return 'empty'
    if c.role == 'flag':
        return f'{short(next(v for v in c.values if v is not None))!r} on {n - c.missing:,} rows, empty on the rest'
    if c.role == 'measure':
        s = f'min {fmt(st["min"])}  median {fmt(st["median"])}  mean {fmt(st["mean"])}  max {fmt(st["max"])}  sum {fmt(st["sum"])}'
    elif c.role == 'time' and 'min' in st:
        if st.get('year_numbers'):
            s = f'{st["min"]} to {st["max"]}, yearly'
        else:
            s = f'{show_date(st["min"], c.grain, c.has_time)} to {show_date(st["max"], c.grain, c.has_time)}, {c.grain or "one date"}'
            if st.get('repeated'):
                s += f', {st["distinct"]:,} distinct'
    elif c.role == 'id':
        s = f'{st["distinct"]:,} distinct, identifies rows; not for charting'
    elif 'top' in st:
        tot = n - c.missing
        s = f'{st["distinct"]:,} distinct: ' + ', '.join(f'{short(k, 24)} {pct(v / tot)}' for k, v in st['top'][:4]) + (' ...' if st['distinct'] > 4 else '')
    else:
        s = f'{st.get("distinct", 0):,} distinct'
    if c.missing:
        s += f'  [{c.missing:,} missing]'
    return s


# ------------------------------------------------------------------ recommendations
def q(name):
    """Quote a field name for a command line when it needs it."""
    return '"' + str(name) + '"' if re.search(r'[^A-Za-z0-9_.,:\-]', str(name)) else str(name)


def spec_json(spec):
    return json.dumps(spec, ensure_ascii=False)


def money(c):
    """A viz.js format string for a measure, from how it was written or named."""
    if c.stats.get('currency'):
        return c.stats['currency']
    if c.stats.get('percent'):
        return '%'
    if re.search(r'(price|cost|amount|revenue|sales|spend|salary|income|usd|dollars)', c.name.lower()) and not c.stats.get('integers'):
        return '$'
    return None


def with_format(spec, c):
    f = money(c)
    if f:
        spec['format'] = f
    return spec


def recommend(rows, cols, by, name, n, facts, hint):
    measures = [c for c in cols if c.role == 'measure']
    times = [c for c in cols if c.role == 'time']
    cats = sorted([c for c in cols if c.role == 'category'], key=lambda c: (not 3 <= c.stats['distinct'] <= 20, -c.stats['distinct'] if 3 <= c.stats['distinct'] <= 20 else c.stats['distinct']))
    labels = [c for c in cols if c.role == 'label']
    recs = []
    base = hint.get('base') or f'python3 {SCRIPT} SOURCE'

    def add(form, why, spec=None, shape=None, title=None):
        r = {'form': form, 'why': why}
        if shape:
            r['shape'] = f'{base} {shape} --out WORK'
            r['shape_args'] = shape
        if spec is not None:
            spec = OrderedDict([('type', spec.pop('type')), ('data', spec.pop('data', name))] + list(spec.items()))
            if title:
                spec['title'] = title
            r['spec'] = spec
        recs.append(r)

    def col_values(c):
        return c.values

    if n == 0:
        return recs
    if n == 1 and measures:
        m = measures[0]
        v = next(x for x in m.values if x is not None)
        facts.append(f'One row: {pretty(m.name)} is {fmt(v)}.')
        add('stat tile or a sentence', 'There is one value. A chart needs something to compare; a number with its label says it.',
            with_format({'type': 'stat', 'data': None, 'value': v, 'label': pretty(m.name)}, m))
        recs[-1]['spec'].pop('data', None)
        return recs

    # Named shapes first: flows and spans are unmistakable from their columns.
    lower = {c.name.lower(): c for c in cols}
    src = next((c for k, c in lower.items() if re.search(r'^(source|src|from|origin)$', k)), None)
    dst = next((c for k, c in lower.items() if re.search(r'^(target|dst|dest|destination|to)$', k)), None)
    if src and dst and measures:
        m = measures[0]
        pairs = Counter()
        for s, t, v in zip(src.values, dst.values, m.values):
            if s is not None and t is not None and v is not None:
                pairs[(s, t)] += v
        if pairs:
            (s, t), v = pairs.most_common(1)[0]
            facts.append(f'The largest flow is {s} to {t}: {fmt(v)} of {fmt(sum(pairs.values()))} ({pct(v / sum(pairs.values()))}).')
            add('sankey', f'The rows are links from {src.name} to {dst.name} with a size. A sankey shows where a total goes; a table of pairs hides it.',
                {'type': 'sankey', 'source': src.name, 'target': dst.name, 'value': m.name}, title=f'Most {pretty(m.name).lower()} flows from {s} to {t}')
            add('bar', 'If only the largest links matter, rank them. A bar chart is easier to read exactly than ribbon widths.',
                shape=f'--group {q(src.name)},{q(dst.name)} --agg sum:{q(m.name)} --sort {q(m.name)}:desc --limit 10 --name {name}_links')
            return recs
    starts = [c for c in times if re.search(r'(start|begin|from|open)', c.name.lower())]
    ends = [c for c in times if re.search(r'(end|finish|until|due|close|to$)', c.name.lower())]
    if starts and (labels or cats):
        lab = (labels or cats[::-1])[0]
        spec = {'type': 'timeline', 'x': lab.name, 'start': starts[0].name}
        if ends:
            spec['end'] = ends[0].name
        if cats and cats[0] is not lab and cats[0].stats['distinct'] <= 6:
            spec['series'] = cats[0].name
        s0 = min(v for v in starts[0].values if v is not None)
        e0 = max(v for v in (ends[0] if ends else starts[0]).values if v is not None)
        facts.append(f'{n} items run from {show_date(s0)} to {show_date(e0)}.')
        add('timeline', 'Each row has a start' + (' and an end' if ends else '') + '. A timeline shows order, overlap and length on one shared axis.', spec,
            title=f'{n} items from {show_date(s0)} to {show_date(e0)}')
        return recs

    t = times[0] if times else None
    m = measures[0] if measures else None

    # ---- time series
    if t and m:
        tvals = t.values
        per_time = Counter(v for v in tvals if v is not None)
        many_per_date = max(per_time.values()) > 1
        series_col = None
        for c in cats:
            pairs = Counter((tv, cv) for tv, cv in zip(tvals, c.values) if tv is not None and cv is not None)
            if pairs and max(pairs.values()) == 1 and c.stats['distinct'] >= 2:
                series_col = c
                break
        if not many_per_date:
            pts = sorted((tv, mv) for tv, mv in zip(tvals, m.values) if tv is not None and mv is not None)
            if len(pts) >= 2:
                series_facts(facts, pts, m, t)
            title = series_title(pts, m, t) if len(pts) >= 2 else None
            alike = [c for c in measures if comparable(c, m)]
            if len(alike) > 1 and len(alike) <= 5:
                add('line', f'{len(alike)} measures over {t.name} on a similar scale: one line each, labelled at its end, shows who leads and when lines cross.',
                    {'type': 'line', 'x': t.name, 'y': [c.name for c in alike]})
            add('line', f'One value per {t.grain or "date"} over {len(pts)} points. A line shows the direction and the turning points.' + (' The line breaks where data is missing.' if (t.stats.get('gaps') or m.missing) else ''),
                with_format({'type': 'line', 'x': t.name, 'y': m.name}, m), title=title)
            if len(pts) <= 14:
                add('bar', f'Only {len(pts)} periods: bars let each one be read and compared exactly.', with_format({'type': 'bar', 'x': t.name, 'y': m.name}, m), title=title)
            if t.grain == 'day' and len(pts) >= 60 and (m.stats['negatives'] == 0):
                add('calendar', 'Daily values over months: a calendar shows weekday rhythm and missing days that a line hides.', {'type': 'calendar', 'x': t.name, 'y': m.name})
            if len(pts) >= 3:
                add('stat tile with sparkline', 'If the reader needs the latest number more than the history, lead with it and keep the line as context.',
                    with_format({'type': 'stat', 'x': t.name, 'y': m.name, 'label': pretty(m.name), 'compare': 'first'}, m))
            if len(measures) > 1 and len(alike) == 1:
                others = ', '.join(c.name for c in measures[1:4])
                recs.append({'form': 'one chart per measure', 'why': f'{others} are on a different scale from {m.name}. Never put two y scales on one chart: draw one chart for each, stacked with the same x axis.'})
            return recs[:4]
        if series_col is not None:
            k = series_col.stats['distinct']
            totals = Counter()
            for cv, mv in zip(series_col.values, m.values):
                if cv is not None and mv is not None:
                    totals[cv] += mv
            top = totals.most_common(1)[0]
            facts.append(f'{k} {series_col.name} values over {len(per_time)} {t.grain or "date"}s. Largest in total: {top[0]} ({fmt(top[1])}, {pct(top[1] / sum(totals.values()))}).' if sum(totals.values()) else f'{k} {series_col.name} values.')
            moves = []
            for key in totals:
                ps = sorted((tv, mv) for tv, cv, mv in zip(tvals, series_col.values, m.values) if cv == key and tv is not None and mv is not None)
                if len(ps) >= 2 and ps[0][1]:
                    moves.append(((ps[-1][1] - ps[0][1]) / abs(ps[0][1]), key, ps[0][1], ps[-1][1]))
            if moves:
                up, down = max(moves), min(moves)
                if up[0] > 0.05:
                    facts.append(f'Biggest rise from first to last {t.grain or "point"}: {up[1]}, {fmt(up[2])} to {fmt(up[3])} (+{pct(up[0])}).')
                if down[0] < -0.05:
                    facts.append(f'Biggest fall: {down[1]}, {fmt(down[2])} to {fmt(down[3])} ({pct(down[0])}).')
            if k <= 6:
                add('line', f'One line per {series_col.name} ({k} of them), labelled at the line ends. Set highlight to the one the page is about.',
                    with_format({'type': 'line', 'x': t.name, 'y': m.name, 'series': series_col.name}, m))
                if m.stats['negatives'] == 0 and looks_like_parts(m, [(1, 1)]):
                    add('stacked area', 'Use only if the total matters as much as the parts and the parts add up to something real. The bottom band is the only one that is easy to read.',
                        with_format({'type': 'area', 'x': t.name, 'y': m.name, 'series': series_col.name, 'stack': True}, m))
            else:
                add('line, top few plus Other', f'{k} lines would tangle. Keep the largest five, fold the rest into Other.',
                    with_format({'type': 'line', 'data': f'{name}_top', 'x': t.name, 'y': m.name, 'series': series_col.name}, m),
                    shape=f'--group {q(t.name)},{q(series_col.name)} --agg sum:{q(m.name)} --top 5 --name {name}_top')
            add('small multiples', f'One small panel per {series_col.name} on a shared scale: each shape is readable and nothing overlaps.',
                with_format({'type': 'area', 'x': t.name, 'y': m.name, 'facet': series_col.name}, m))
            if k > 6 and len(per_time) <= 40:
                add('heatmap', f'{k} rows by {len(per_time)} periods: colour shows where the high and low cells sit.', {'type': 'heatmap', 'x': t.name, 'y': series_col.name, 'value': m.name})
            return recs[:4]
        # Many rows per date: an event log. Aggregate first.
        span_days = (t.stats['max'] - t.stats['min']).days if 'min' in t.stats and not t.stats.get('year_numbers') else 0
        grain = 'day' if span_days <= 45 else 'week' if span_days <= 200 else 'month' if span_days <= 1500 else 'year'
        facts.append(f'{n:,} rows over {len(per_time):,} distinct {t.name} values: this is a log of events, not one value per period. Aggregate before drawing.')
        add('line of totals', f'Sum {m.name} per {grain}, then draw the line. Raw events on a time axis are noise.',
            with_format({'type': 'line', 'data': f'{name}_by_{grain}', 'x': t.name, 'y': m.name}, m),
            shape=f'--resample {grain} --date {q(t.name)} --agg sum:{q(m.name)} --name {name}_by_{grain}')
        if cats:
            c = cats[0]
            add('bar by ' + c.name, f'Total {m.name} per {c.name}, sorted: which {c.name} matters most.',
                with_format({'type': 'bar', 'data': f'{name}_by_{slug(c.name)}', 'x': c.name, 'y': m.name, 'sort': 'desc'}, m),
                shape=f'--group {q(c.name)} --agg sum:{q(m.name)} --top 8 --name {name}_by_{slug(c.name)}')
        histogram_rec(add, m, name, f'How big a typical {m.name} is.')
        return recs[:4]

    # ---- time with no measure: count events
    if t and not m and n > 1:
        span_days = (t.stats['max'] - t.stats['min']).days if 'min' in t.stats and not t.stats.get('year_numbers') else 0
        grain = 'day' if span_days <= 45 else 'week' if span_days <= 200 else 'month' if span_days <= 1500 else 'year'
        facts.append(f'{n:,} dated rows and no numeric measure: the measure is the count of rows.')
        add('bar of counts', f'Count rows per {grain}.', {'type': 'bar', 'data': f'{name}_by_{grain}', 'x': t.name, 'y': 'count'},
            shape=f'--resample {grain} --date {q(t.name)} --agg count --name {name}_by_{grain}')
        if cats:
            add('bar by ' + cats[0].name, f'Count rows per {cats[0].name}.', {'type': 'bar', 'data': f'{name}_by_{slug(cats[0].name)}', 'x': cats[0].name, 'y': 'count', 'sort': 'desc'},
                shape=f'--group {cats[0].name} --agg count --top 8 --name {name}_by_{slug(cats[0].name)}')
        return recs

    # ---- categories and measures
    lab = labels[0] if labels else None
    cat = lab or (cats[-1] if cats and max(Counter(v for v in cats[-1].values if v is not None).values()) == 1 else None)
    if cat is not None and m:
        pairs = sorted(((mv, cv) for cv, mv in zip(cat.values, m.values) if cv is not None and mv is not None), reverse=True)
        k = len(pairs)
        total = sum(p[0] for p in pairs)
        nonneg = all(p[0] >= 0 for p in pairs)
        if pairs:
            top = pairs[0]
            if nonneg and total:
                facts.append(f'{top[1]} is the largest {m.name}: {fmt(top[0])}, {pct(top[0] / total)} of the total {fmt(total)}.')
                if k >= 5:
                    facts.append(f'The top 3 of {k} make up {pct(sum(p[0] for p in pairs[:3]) / total)}; the smallest is {pairs[-1][1]} at {fmt(pairs[-1][0])}.')
            else:
                facts.append(f'{top[1]} is highest at {fmt(top[0])}; {pairs[-1][1]} is lowest at {fmt(pairs[-1][0])}.')
        title = f'{top[1]} has the highest {pretty(m.name).lower()}' if pairs else None
        if len(measures) >= 2:
            a, b = measures[0], measures[1]
            r = pearson(a.values, b.values)
            if comparable(a, b):
                add('dumbbell', f'Two comparable values per {cat.name} ({a.name}, {b.name}): a dumbbell shows each pair and the gap between them.',
                    with_format({'type': 'dumbbell', 'x': cat.name, 'y': [a.name, b.name], 'sort': 'gap'}, a))
                if k <= 12:
                    add('slope', 'If the two columns are a before and an after, a slope chart shows who rose, who fell and who crossed.',
                        with_format({'type': 'slope', 'x': cat.name, 'y': [a.name, b.name]}, a))
            if r is not None:
                facts.append(f'{pretty(a.name)} and {b.name} ' + ('rise together' if r > 0.6 else 'move in opposite directions' if r < -0.6 else 'show no clear straight-line link') + f' (r = {r:.2f}, {k} rows).')
            spec = {'type': 'scatter', 'x': a.name, 'y': b.name, 'label': cat.name}
            if len(measures) >= 3:
                spec['size'] = measures[2].name
            if cats and cats[0] is not cat and cats[0].stats['distinct'] <= 6:
                spec['series'] = cats[0].name
            lg = ('x' if a.stats.get('skewed') else '') + ('y' if b.stats.get('skewed') else '')
            if lg:
                spec['log'] = lg
            if not comparable(a, b) or k > 12:
                add('scatter', f'Two measures per {cat.name}: a scatter shows whether they move together and which rows stand apart.', spec)
        horizontal = {'type': 'bar', 'x': cat.name, 'y': m.name, 'sort': 'desc'}
        if k <= 30:
            add('bar', f'{k} named things and one number each. Sorted bars from a zero baseline give rank and size at once.', with_format(horizontal, m), title=title)
        else:
            add('bar, top few plus Other', f'{k} bars is a wall. Keep the largest 12 and fold the rest into Other, or use a table with a search box.',
                with_format({'type': 'bar', 'data': f'{name}_top', 'x': cat.name, 'y': m.name, 'sort': 'desc'}, m), shape=f'--group {q(cat.name)} --agg sum:{q(m.name)} --top 12 --name {name}_top', title=title)
        if nonneg and total and 2 <= k <= 6 and looks_like_parts(m, pairs):
            add('waffle', 'The values are shares of one whole and there are few of them: 100 squares make each share countable.', {'type': 'waffle', 'x': cat.name, 'y': m.name})
        if nonneg and total and k > 12:
            spec = {'type': 'treemap', 'x': cat.name, 'y': m.name}
            if cats and cats[0] is not cat and cats[0].stats['distinct'] <= 6:
                spec['series'] = cats[0].name
            add('treemap', f'{k} parts of one total: area shows the few that dominate and keeps the long tail visible.', spec)
        if len(measures) == 1 and k > 20:
            histogram_rec(add, m, name, f'If the names matter less than the spread, show how {m.name} is distributed.')
        return recs[:4]

    if cats and m:
        c = cats[0]
        groups = {}
        for cv, mv in zip(c.values, m.values):
            if cv is not None and mv is not None:
                groups.setdefault(cv, []).append(mv)
        meds = sorted(((statistics.median(v), k, len(v)) for k, v in groups.items()), reverse=True)
        if len(meds) >= 2:
            facts.append(f'Median {m.name} is highest for {meds[0][1]} ({fmt(meds[0][0])}, {meds[0][2]} rows) and lowest for {meds[-1][1]} ({fmt(meds[-1][0])}, {meds[-1][2]} rows).')
        small = [k for _, k, cnt in meds if cnt < 5]
        if small:
            facts.append(f'{len(small)} group(s) have fewer than 5 rows ({", ".join(map(str, small[:4]))}): too few for an average to mean much. Show their points.')
        k = len(groups)
        most = max(len(v) for v in groups.values())
        if k <= 12:
            if most <= 400:
                add('strip', f'Several rows per {c.name}: one dot per row shows the spread, the clusters and the stragglers that an average hides.',
                    with_format({'type': 'strip', 'x': c.name, 'y': m.name}, m), title=f'{pretty(meds[0][1])} runs highest on {pretty(m.name).lower()}' if meds else None)
            add('box', f'Summarises the spread per {c.name} when there are too many dots to draw. Groups under 5 rows are drawn as dots.', with_format({'type': 'box', 'x': c.name, 'y': m.name}, m))
        add('bar of totals', f'If the reader wants one number per {c.name}, total (or average) first. Say which in the title.',
            with_format({'type': 'bar', 'data': f'{name}_by_{slug(c.name)}', 'x': c.name, 'y': m.name, 'sort': 'desc'}, m),
            shape=f'--group {q(c.name)} --agg sum:{q(m.name)}' + (' --top 10' if k > 12 else '') + f' --name {name}_by_{slug(c.name)}')
        if len(cats) >= 2 and cats[1].stats['distinct'] <= 30:
            c2 = cats[1]
            add('heatmap', f'{c.name} against {c2.name}: colour shows which combinations run high.',
                {'type': 'heatmap', 'data': f'{name}_grid', 'x': c.name, 'y': c2.name, 'value': m.name},
                shape=f'--group {q(c.name)},{q(c2.name)} --agg sum:{q(m.name)} --name {name}_grid')
        if len(measures) >= 2:
            r = pearson(measures[0].values, measures[1].values)
            if r is not None and abs(r) >= 0.5:
                facts.append(f'{pretty(measures[0].name)} and {measures[1].name} ' + ('rise together' if r > 0 else 'move in opposite directions') + f' (r = {r:.2f}).')
                add('scatter', 'Two measures that move together: a scatter shows the link and the rows that break it.',
                    {'type': 'scatter', 'x': measures[0].name, 'y': measures[1].name, 'series': c.name if k <= 6 else None, 'trend': True})
                if recs[-1]['spec'].get('series') is None:
                    recs[-1]['spec'].pop('series', None)
        return recs[:4]

    # ---- measures only
    if m:
        if len(measures) >= 2:
            best, pair = 0, (measures[0], measures[1])
            for i, a in enumerate(measures[:6]):
                for b in measures[i + 1:6]:
                    r = pearson(a.values, b.values)
                    if r is not None and abs(r) > abs(best):
                        best, pair = r, (a, b)
            a, b = pair
            if best:
                facts.append(f'{pretty(a.name)} and {b.name} ' + ('rise together' if best > 0.6 else 'move in opposite directions' if best < -0.6 else 'are only loosely linked') + f' (r = {best:.2f}, {n} rows).')
            spec = {'type': 'scatter', 'x': a.name, 'y': b.name, 'trend': abs(best) >= 0.5}
            if len(measures) >= 3:
                spec['size'] = next(c.name for c in measures if c not in pair)
            add('scatter', 'Two measures per row and no categories: a scatter shows the relationship and the outliers.', spec,
                title=f'{pretty(b.name)} {"rises" if best > 0 else "falls"} with {a.name}' if abs(best) >= 0.6 else None)
        histogram_rec(add, m, name, f'{n:,} values of {m.name}: a histogram shows where most of them sit.')
        if n <= 300:
            add('strip', 'With this few rows, draw every value as a dot: nothing is hidden inside a bin.', with_format({'type': 'strip', 'y': m.name}, m))
        return recs[:4]

    # ---- categories only: count rows
    if cats:
        c = cats[0] if cats[0].stats['distinct'] > 2 or len(cats) == 1 else cats[min(1, len(cats) - 1)]
        top = c.stats.get('top') or []
        if top:
            facts.append(f'No numeric measure: the measure is the count of rows. Most common {c.name}: {top[0][0]} ({top[0][1]:,} of {n:,}, {pct(top[0][1] / n)}).')
        add('bar of counts', f'Count rows per {c.name} and sort.', {'type': 'bar', 'data': f'{name}_by_{slug(c.name)}', 'x': c.name, 'y': 'count', 'sort': 'desc'},
            shape=f'--group {q(c.name)} --agg count' + (' --top 10' if c.stats['distinct'] > 12 else '') + f' --name {name}_by_{slug(c.name)}',
            title=f'{top[0][0]} is the most common {pretty(c.name).lower()}' if top else None)
        if len(cats) >= 2:
            c2 = next(x for x in cats if x is not c)
            add('heatmap of counts', f'How {c.name} and {c2.name} combine.', {'type': 'heatmap', 'data': f'{name}_grid', 'x': c.name, 'y': c2.name, 'value': 'count'},
                shape=f'--group {q(c.name)},{q(c2.name)} --agg count --name {name}_grid')
        return recs
    recs.append({'form': 'table', 'why': 'No numbers, dates or repeating categories were found. This is text: show it as a table or a list, not a chart.'})
    return recs


def histogram_rec(add, m, name, why):
    """A histogram; when a few huge values would flatten it, bin the typical range and say what was left out."""
    hi = m.stats['outliers_high']
    good = [v for v in m.values if v is not None]
    if hi and len(hi) <= 0.15 * len(good) and (m.stats['max'] - m.stats['min']) > 6 * (m.stats['q3'] - m.stats['q1'] or 1):
        cut = max(v for v in good if v < hi[0])
        add('histogram of the typical range', why + f' {len(hi)} value(s) above {fmt(cut)} would squash everything else into one bar, so they are left out: the note must say so.',
            with_format({'type': 'histogram', 'data': f'{name}_typical', 'x': m.name, 'note': f'{len(hi)} larger values, up to {fmt(m.stats["max"])}, are not shown.'}, m),
            shape=f'--where "{m.name}<={cut}" --select {q(m.name)} --name {name}_typical', title=spread_title(m))
    else:
        add('histogram', why, with_format({'type': 'histogram', 'x': m.name}, m), title=spread_title(m))


def comparable(a, b):
    """Same kind of quantity: ranges overlap enough to share one axis."""
    if a is b:
        return True
    la, ha, lb, hb = a.stats['min'], a.stats['max'], b.stats['min'], b.stats['max']
    span = max(ha, hb) - min(la, lb)
    if not span:
        return True
    return (ha - la) > span * 0.15 and (hb - lb) > span * 0.15 or (min(ha, hb) - max(la, lb)) > span * 0.3


def looks_like_parts(m, pairs):
    total = sum(p[0] for p in pairs)
    return abs(total - 100) < 1.5 or abs(total - 1) < 0.015 or re.search(r'(share|percent|pct|count|total|votes|spend|amount|sales|revenue|budget|hours|cost)', m.name.lower()) is not None


def series_facts(facts, pts, m, t):
    first, last = pts[0], pts[-1]
    hi = max(pts, key=lambda p: p[1])
    lo = min(pts, key=lambda p: p[1])
    show = (lambda d: str(d)) if t.stats.get('year_numbers') else (lambda d: show_date(d, t.grain, t.has_time))
    ch = last[1] - first[1]
    rel = f' ({"+" if ch > 0 else ""}{pct(ch / abs(first[1]))})' if first[1] else ''
    facts.append(f'{pretty(m.name)} went from {fmt(first[1])} ({show(first[0])}) to {fmt(last[1])} ({show(last[0])}): {"up" if ch > 0 else "down" if ch < 0 else "no change"} {fmt(abs(ch))}{rel}.')
    facts.append(f'Highest {fmt(hi[1])} on {show(hi[0])}; lowest {fmt(lo[1])} on {show(lo[0])}.')
    if len(pts) >= 8:
        k = max(2, len(pts) // 4)
        early = statistics.fmean(p[1] for p in pts[:k])
        late = statistics.fmean(p[1] for p in pts[-k:])
        if early and abs(late - early) / abs(early) >= 0.1:
            facts.append(f'The last {k} points average {fmt(late)} against {fmt(early)} for the first {k}: {"higher" if late > early else "lower"} by {pct(abs(late - early) / abs(early))}.')


def series_title(pts, m, t):
    first, last = pts[0], pts[-1]
    show = (lambda d: str(d)) if t.stats.get('year_numbers') else (lambda d: show_date(d, t.grain, t.has_time))
    ch = last[1] - first[1]
    if not first[1] or abs(ch) / abs(first[1]) < 0.03:
        return f'{pretty(m.name)} held near {fmt(last[1])} from {show(first[0])} to {show(last[0])}'
    return f'{pretty(m.name)} {"rose" if ch > 0 else "fell"} {pct(abs(ch) / abs(first[1]))} from {show(first[0])} to {show(last[0])}'


def spread_title(m):
    st = m.stats
    return f'Half of all {pretty(m.name).lower()} values fall between {fmt(st["q1"])} and {fmt(st["q3"])}'


# ------------------------------------------------------------------ shaping
AGGS = {
    'sum': lambda v: sum(v) if v else None,
    'mean': lambda v: statistics.fmean(v) if v else None,
    'median': lambda v: statistics.median(v) if v else None,
    'min': lambda v: min(v) if v else None,
    'max': lambda v: max(v) if v else None,
    'first': lambda v: v[0] if v else None,
    'last': lambda v: v[-1] if v else None,
}


def need_col(by, name, what):
    if name not in by:
        die(f'{what} names "{name}", which is not a column. Columns: ' + ', '.join(by) + '.')
    return by[name]


def shape(rep, args):
    """Apply the shaping options to the cleaned rows. Returns (rows, list of what was done)."""
    cols = rep['_cols']
    by = {c.name: c for c in cols}
    n = rep['rows']
    rows = [OrderedDict((c.name, c.values[i]) for c in cols) for i in range(n)]
    did = []
    for w in args.where or []:
        mt = re.match(r'^\s*([^=!<>~]+?)\s*(>=|<=|!=|=|>|<|~)\s*(.*)$', w)
        if not mt:
            die(f'--where "{w}" is not of the form field=value (operators: = != > >= < <= ~ for contains).')
        f, op, val = mt.group(1), mt.group(2), mt.group(3).strip()
        c = need_col(by, f, '--where')
        if c.type == 'number':
            ref = parse_number(val)
        elif c.type == 'date':
            pd = parse_date(val)
            ref = pd[0] if pd else None
        else:
            ref = val
        if ref is None:
            die(f'--where "{w}": "{val}" is not a {c.type}, which is what column {f} holds.')
        def keep(v, op=op, ref=ref):
            if v is None:
                return False
            if op == '~':
                return str(ref).lower() in str(v).lower()
            if isinstance(v, bool):
                v = str(v).lower()
                r2 = str(ref).lower()
            else:
                r2 = ref
            return {'=': v == r2, '!=': v != r2, '>': v > r2, '>=': v >= r2, '<': v < r2, '<=': v <= r2}[op]
        before = len(rows)
        rows = [r for r in rows if keep(r[f])]
        did.append(f'kept {len(rows):,} of {before:,} rows where {f} {op} {val}')

    group = [g.strip() for g in (args.group or '').split(',') if g.strip()]
    for g in group:
        need_col(by, g, '--group')
    tcol = None
    if args.resample:
        if args.resample not in ('hour', 'day', 'week', 'month', 'quarter', 'year'):
            die('--resample takes hour, day, week, month, quarter or year.')
        tname = args.date or next((c.name for c in cols if c.type == 'date'), None)
        if not tname:
            die('--resample needs a date column and none was found. Name one with --date.')
        tcol = need_col(by, tname, '--date')
        if tcol.type != 'date':
            die(f'--date names "{tname}", which does not hold dates.')
        dropped = sum(1 for r in rows if r[tname] is None)
        rows = [r for r in rows if r[tname] is not None]
        days = sorted({(r[tname].year, r[tname].month, r[tname].day) for r in rows})
        if args.resample in ('week', 'month', 'quarter', 'year') and len(days) > 1:
            # Half a month beside whole ones reads as a collapse. Only daily (or finer) data can tell.
            one = dt.timedelta(days=1)
            at = [dt.datetime(*d) for d in days]
            steps = sorted(b - a for a, b in zip(at, at[1:]))
            if steps[len(steps) // 2] <= one:
                if period_start(at[-1] + one, args.resample) == period_start(at[-1], args.resample):
                    did.append(f'THE LAST {args.resample.upper()} IS NOT COMPLETE: data stops on {at[-1]:%Y-%m-%d}. Leave it out (--where) or say so in the note, and do not call it a fall.')
                if period_start(at[0], args.resample) != at[0]:
                    did.append(f'THE FIRST {args.resample.upper()} IS NOT COMPLETE: data starts on {at[0]:%Y-%m-%d}.')
        for r in rows:
            r[tname] = period_start(r[tname], args.resample)
        if dropped:
            did.append(f'dropped {dropped} row(s) with no {tname}')
        group = [tname] + [g for g in group if g != tname]
    aggs = []
    if group or args.agg:
        for a in (args.agg or 'count').split(','):
            a = a.strip()
            if a == 'count':
                aggs.append(('count', None, 'count'))
                continue
            mt = re.match(r'^(sum|mean|median|min|max|first|last|distinct):(.+)$', a)
            if not mt:
                die(f'--agg "{a}" is not understood. Use count, or one of sum mean median min max first last distinct followed by :field, for example sum:amount.')
            c = need_col(by, mt.group(2), '--agg')
            if mt.group(1) in ('sum', 'mean', 'median') and c.type != 'number':
                die(f'--agg {a}: column {c.name} holds {c.type} values, not numbers.')
            aggs.append((mt.group(1), c.name, None))
        fields = Counter(f for _, f, _ in aggs if f)
        aggs = [(fn, f, out or (f if fields[f] == 1 else f'{f}_{fn}')) for fn, f, out in aggs]
        if not group:
            die('--agg needs --group or --resample to say what to aggregate by.')

    if group:
        if args.top:
            gf = next((g for g in group if not (tcol and g == tcol.name)), None)
            if not gf:
                die('--top needs a --group field to rank.')
            fn, f, _ = aggs[0]
            score = Counter()
            for r in rows:
                if r[gf] is None:
                    continue
                score[r[gf]] += 1 if fn in ('count', 'distinct', 'first', 'last') or not isinstance(r.get(f), (int, float)) else r[f]
            keepers = set(k for k, _ in score.most_common(args.top))
            folded = len(score) - len(keepers)
            if folded > 0:
                other = args.other_label
                for r in rows:
                    if r[gf] is not None and r[gf] not in keepers:
                        r[gf] = other
                did.append(f'kept the top {len(keepers)} {gf} values by {fn}{":" + f if f else ""} and folded {folded} into "{other}"')
        buckets = OrderedDict()
        for r in rows:
            key = tuple(r[g] for g in group)
            if any(k is None for k in key):
                continue
            buckets.setdefault(key, []).append(r)
        if tcol and tcol.name == group[0]:
            # Fill empty periods so a gap is a gap: zero for counts and sums, null for the rest.
            have = sorted(set(k[0] for k in buckets))
            if have:
                rest = list(OrderedDict.fromkeys(k[1:] for k in buckets))
                added = 0
                for p in periods(have[0], have[-1], args.resample):
                    for tail in rest:
                        if (p,) + tail not in buckets:
                            buckets[(p,) + tail] = []
                            added += 1
                if added:
                    did.append(f'added {added} empty {args.resample}(s): count and sum are 0 there, other aggregates are null')
        out = []
        for key in sorted(buckets, key=lambda k: tuple((0, x) if not isinstance(x, str) else (1, x) for x in k)) if tcol else buckets:
            rs = buckets[key]
            row = OrderedDict(zip(group, key))
            for fn, f, name in aggs:
                if fn == 'count':
                    row[name] = len(rs)
                    continue
                vals = [r[f] for r in rs if r[f] is not None]
                if fn == 'distinct':
                    row[name] = len(set(vals))
                elif fn == 'sum' and not vals:
                    row[name] = 0 if not rs else None
                else:
                    v = AGGS[fn](vals)
                    row[name] = round(v, 6) if isinstance(v, float) else v
            out.append(row)
        if args.top and not tcol:
            gf = group[0]
            first = aggs[0][2]
            out.sort(key=lambda r: (r[gf] == args.other_label, -(r[first] or 0)))
        rows = out
        did.append(f'grouped by {", ".join(group)}' + (f' ({args.resample} periods)' if tcol else '') + ': ' + ', '.join(f'{fn}{" of " + f if f else ""} as {name}' for fn, f, name in aggs) + f'; {len(rows):,} rows')

    if args.pivot:
        if args.pivot not in group or len(group) != 2:
            die('--pivot needs exactly two --group fields (or --resample plus one), and must name one of them.')
        keep = next(g for g in group if g != args.pivot)
        val = aggs[0][2]
        wide = OrderedDict()
        names = list(OrderedDict.fromkeys(str(r[args.pivot]) for r in rows))
        for r in rows:
            w = wide.setdefault(r[keep], OrderedDict([(keep, r[keep])] + [(nm, None) for nm in names]))
            w[str(r[args.pivot])] = r[val]
        rows = list(wide.values())
        did.append(f'pivoted {args.pivot} into {len(names)} columns holding {val}: ' + ', '.join(names[:8]) + (' ...' if len(names) > 8 else ''))

    if args.bin:
        f, _, k = args.bin.partition(':')
        c = need_col(by, f, '--bin')
        vals = [r[f] for r in rows if isinstance(r.get(f), (int, float)) and not isinstance(r.get(f), bool)]
        if not vals:
            die(f'--bin names "{f}", which holds no numbers.')
        want = int(k) if k.isdigit() else max(5, min(24, math.ceil(math.log2(len(vals))) + 1))
        lo, hi = min(vals), max(vals)
        step = nice_step((hi - lo) / want if hi > lo else 1)
        start = math.floor(lo / step) * step
        nb = max(1, math.ceil((hi - start) / step + 1e-9))
        counts = [0] * nb
        for v in vals:
            counts[min(nb - 1, int((v - start) / step + 1e-9))] += 1
        rows = [OrderedDict([('from', round(start + i * step, 10)), ('to', round(start + (i + 1) * step, 10)), ('label', f'{fmt(start + i * step)} to {fmt(start + (i + 1) * step)}'), ('count', cnt)]) for i, cnt in enumerate(counts)]
        did.append(f'binned {f} into {nb} bins of width {fmt(step)}')

    if args.select:
        keep = [s.strip() for s in args.select.split(',') if s.strip()]
        for k in keep:
            if rows and k not in rows[0]:
                die(f'--select names "{k}", which is not a field here. Fields: ' + ', '.join(rows[0]) + '.')
        rows = [OrderedDict((k, r[k]) for k in keep) for r in rows]
        did.append('kept fields ' + ', '.join(keep))
    if args.sort:
        f, _, way = args.sort.partition(':')
        if rows and f not in rows[0]:
            die(f'--sort names "{f}", which is not a field here. Fields: ' + ', '.join(rows[0]) + '.')
        rows.sort(key=lambda r: (r[f] is None, r[f] if not isinstance(r[f], str) else r[f].lower()), reverse=way == 'desc')
        if way == 'desc':
            rows.sort(key=lambda r: r[f] is None)
        did.append(f'sorted by {f}' + (' descending' if way == 'desc' else ''))
    if args.limit:
        if len(rows) > args.limit:
            did.append(f'kept the first {args.limit} of {len(rows):,} rows')
        rows = rows[:args.limit]
    tgrain = args.resample
    for r in rows:
        for k, v in r.items():
            if isinstance(v, dt.datetime):
                has_time = (by[k].has_time if k in by else False) and tgrain not in ('day', 'week', 'month', 'quarter', 'year')
                r[k] = iso(v, has_time or tgrain == 'hour')
    return rows, did


def nice_step(raw):
    p = 10 ** math.floor(math.log10(raw)) if raw > 0 else 1
    f = raw / p
    return (1 if f <= 1 else 2 if f <= 2 else 2.5 if f <= 2.5 else 5 if f <= 5 else 10) * p


# ------------------------------------------------------------------ output
def print_report(rep, wrote=None):
    n = rep['rows']
    cols = rep['_cols']
    print(f'SOURCE  {rep["source"]}  {n:,} rows x {len(cols)} columns')
    if wrote:
        print(f'WROTE   {wrote}')
    print('\nCOLUMNS')
    w = max((len(c.name) for c in cols), default=4)
    for c in cols:
        print(f'  {c.name:<{w}}  {c.role:<8}  {column_line(c, n)}')
    print('\nPROBLEMS' + ('' if rep['problems'] else '\n  none found'))
    for p in rep['problems']:
        print('  - ' + p)
    print('\nFACTS WORTH SAYING (each is computed from the data; check it reads true before using it as a title)' + ('' if rep['facts'] else '\n  none drafted'))
    for f in rep['facts']:
        print('  - ' + f)
    print('\nFORMS' + ('' if rep['forms'] else '\n  nothing to chart'))
    for i, r in enumerate(rep['forms'], 1):
        print(f'  {i}. {r["form"]}')
        print(f'     why:   {r["why"]}')
        if r.get('shape'):
            print(f'     shape: {r["shape"]}')
        if r.get('spec'):
            print(f'     spec:  {spec_json(r["spec"])}')
    if rep['forms']:
        print('\nNEXT')
        print('  Pick the form that answers the reader\'s question, not the first one listed.')
        if not wrote:
            print('  A spec with "data": "' + rep['name'] + '" reads the dataset of that name: add --out WORK to write WORK/data/' + rep['name'] + '.json.')
        if any(r.get('shape') for r in rep['forms']):
            print('  A "shape" line is a command to run first; replace SOURCE and WORK. It writes the dataset its spec names.')
        print('  Replace or write the title so it states the finding. Then: viz.chart(element, spec).')


def to_json(rep, wrote=None, did=None):
    out = {k: v for k, v in rep.items() if not k.startswith('_')}
    if wrote:
        out['wrote'] = wrote
    if did:
        out['shaped'] = did
    return json.dumps(out, ensure_ascii=False, indent=1, default=str)


def main():
    ap = argparse.ArgumentParser(prog='profile.py', description='Profile data, recommend chart forms with viz.js specs, and shape data into WORK/data/NAME.json.',
                                 epilog='Examples:\n  profile.py sales.csv\n  profile.py home.db --table readings\n  profile.py sales.csv --resample month --agg sum:amount --out work --name monthly\n  profile.py sales.csv --group region --agg sum:amount,count --top 6 --out work --name by_region',
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('source', help='CSV, TSV, JSON, JSONL or SQLite file')
    ap.add_argument('--table', help='SQLite: the table or view to read')
    ap.add_argument('--query', help='SQLite: a SELECT to read instead of a whole table')
    ap.add_argument('--json', action='store_true', help='print the report as JSON')
    ap.add_argument('--out', metavar='WORK', help='working folder: write the rows to WORK/data/NAME.json')
    ap.add_argument('--name', help='dataset name (default: from the file or table name)')
    ap.add_argument('--where', action='append', metavar='"FIELD OP VALUE"', help='keep matching rows; OP is = != > >= < <= or ~ (contains). Repeatable')
    ap.add_argument('--group', metavar='A[,B]', help='group by these fields')
    ap.add_argument('--resample', metavar='PERIOD', help='group dates into hour, day, week, month, quarter or year')
    ap.add_argument('--date', metavar='FIELD', help='the date field for --resample (default: the first date column)')
    ap.add_argument('--agg', metavar='FN:FIELD[,..]', help='count, or sum|mean|median|min|max|first|last|distinct:FIELD (default: count)')
    ap.add_argument('--top', type=int, metavar='N', help='keep the N largest groups, fold the rest into Other')
    ap.add_argument('--other-label', default='Other', help='name for the folded group (default: Other)')
    ap.add_argument('--pivot', metavar='FIELD', help='spread one of two group fields into columns')
    ap.add_argument('--bin', metavar='FIELD[:N]', help='count a numeric field into N bins')
    ap.add_argument('--select', metavar='A,B', help='keep only these fields')
    ap.add_argument('--sort', metavar='FIELD[:desc]', help='sort the result')
    ap.add_argument('--limit', type=int, metavar='N', help='keep the first N rows of the result')
    args = ap.parse_args()

    rows, kind, extra = load(args.source, args.table, args.query)
    stem = args.table or os.path.splitext(os.path.basename(args.source))[0]
    name = slug(args.name or stem)
    src = f'{args.source} ({kind})'
    base = f'python3 {SCRIPT} {args.source}' + (f' --table {args.table}' if args.table else '') + (f' --query "{args.query}"' if args.query else '')
    rep = analyse(rows, name, src, extra, {'base': base})
    shaping = any([args.where, args.group, args.resample, args.agg, args.pivot, args.bin, args.select, args.sort, args.limit])
    wrote, did = None, None
    if shaping:
        shaped, did = shape(rep, args)
        if not args.name:
            name = slug(stem + '_shaped')
        rep = analyse(shaped, name, f'{src}, shaped', None, {'base': base})
        out_rows = shaped
    else:
        out_rows = clean_rows(rep['_cols'], rep['rows'])
    if args.out:
        folder = os.path.join(args.out, 'data')
        os.makedirs(folder, exist_ok=True)
        wrote = os.path.join(folder, name + '.json')
        with open(wrote, 'w', encoding='utf-8') as fh:
            json.dump(out_rows, fh, ensure_ascii=False, separators=(',', ':'))
        size = os.path.getsize(wrote)
        wrote += f' ({len(out_rows):,} rows, {size / 1024:.1f} KB)'
        if size > 1_500_000:
            rep['problems'].append(f'The dataset file is {size / 1e6:.1f} MB. A page loads faster with a few thousand rows: aggregate with --group or --resample.')
    if args.json:
        print(to_json(rep, wrote, did))
        return
    if did:
        print('SHAPED')
        for d in did:
            print('  - ' + d)
        if not args.out:
            print('  (not written: add --out WORK to save it)')
        for r in out_rows[:3]:
            print('  ' + json.dumps(r, ensure_ascii=False, default=str))
        print()
    print_report(rep, wrote)


if __name__ == '__main__':
    try:
        main()
    except BrokenPipeError:
        pass
