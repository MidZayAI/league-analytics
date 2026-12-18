"""Injury news: what reporters said about a player's timeline and his next game, read from ESPN's fantasy news
(RotoWire write-ups, public, no login), and how that has played out.

read(headline, published) pulls three things out of one write-up:
  timeline  {"kind", "lo", "hi"} in days from the report, or None
              reeval   "will be re-evaluated in 10-14 days"           (an earliest look, not a return)
              miss     "expected to miss four-to-six weeks", "out a week or two", "week-to-week"
              atleast  "will miss at least two more weeks"
              season   "out for the season", "season-ending surgery"
              open     "out indefinitely", "no timetable for a return" (no range: the return curve is used)
  word      the next game's status: questionable / doubtful / probable / out / available, with that game's date
  source    "Shams Charania (ESPN)", "Hawks' official site", ...
Only these parsed fields are stored (data/raw/nba/{season}/news.json); the write-ups themselves are RotoWire's text
and stay on ESPN.

The fitted numbers below come from fit() on the current season (see __main__). They are refit by hand as more
news piles up: python pipeline/injury_news.py --fit
"""
import json
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nba_logs  # noqa: E402

OUT = nba_logs.OUT
NEWS = "https://site.api.espn.com/apis/fantasy/v2/games/fba/news/players"
SEASON_START = {2027: "2026-09-20"}

NUM = {"a": 1, "an": 1, "one": 1, "two": 2, "couple": 2, "a couple": 2, "three": 3, "few": 3, "a few": 3, "four": 4, "several": 4,
       "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "twelve": 12}
UNIT = {"day": 1, "week": 7, "month": 30}
N = r"(\d+|a couple(?: of)?|couple(?: of)?|a few|few|several|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve)"
SPAN = re.compile(N + r"(?:\s*(?:-|to|-to-|or)\s*" + N + r")?\s*(?:more\s+|additional\s+)?(day|week|month)s?\b", re.I)
SEASON = re.compile(r"(rest|remainder) of the (regular )?season|for the season|season-ending|miss the (20\d\d-\d\d|entire) season|out for the year", re.I)
OPEN = re.compile(r"indefinitely|without a timetable|no timetable|(?:doesn't|does not|don't) have a timetable|no (?:set |clear )?timeline", re.I)
WTW = re.compile(r"week-to-week", re.I)
TIMEWORD = re.compile(r"re-?evaluat|miss|sidelined|out\b|recover|return|absen|shelved", re.I)
WORDS = [("doubtful", "doubtful"), ("questionable", "questionable"), ("game-time decision", "questionable"), ("probable", "probable"),
         ("ruled out", "out"), ("won't play", "out"), ("will not play", "out"), ("won't suit up", "out"), ("not play", "out"),
         ("is out for", "out"), ("will be out for", "out"), ("out for", "out"), ("won't be available", "out"), ("unavailable", "out"),
         ("not listed on", "available"), ("available", "available"), ("will play", "available"), ("expected to play", "available"),
         ("cleared to play", "available"), ("will return", "available"), ("starting lineup", "available"), ("will start", "available")]
WORD_RE = re.compile("|".join(re.escape(w) for w, _ in WORDS), re.I)
DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
DAY_RE = re.compile(r"\b(" + "|".join(DAYS) + r")(?:'s|\b)", re.I)
SRC = [re.compile(r"(?:,|per|according to)\s+(?:NBA (?:insider|reporter) )?([A-Z][\w.'-]+(?: [A-Z][\w.'-]+){1,3}) of (?:the |The )?([^,.]+?)(?: reports?|\.|,|$)"),
       re.compile(r"(?:NBA (?:insider|reporter) |, )([A-Z][\w.'-]+ [A-Z][\w.'-]+) reports"),
       re.compile(r"the ([A-Z][\w.]+(?: [A-Z][\w.]+)?) (?:announced|said|confirmed)")]


def _n(s):
    s = s.lower().replace(" of", "").strip()
    return int(s) if s.isdigit() else NUM.get(s, NUM.get(s.split()[-1]))


def et_day(published):
    """The report's date in US Eastern time (ESPN stamps UTC)."""
    return (datetime.fromisoformat(published.replace("Z", "+00:00")) - timedelta(hours=5)).date()


def timeline(text):
    t = text.split(" Watch ")[0]
    if SEASON.search(t) and re.search(r"miss|out|surgery|sidelined|ending|shut down|done", t, re.I):
        return {"kind": "season", "lo": None, "hi": None}
    if WTW.search(t):
        return {"kind": "miss", "lo": 7, "hi": 14}
    for m in SPAN.finditer(t):
        before = t[max(0, m.start() - 70):m.start()]
        if not TIMEWORD.search(before) or re.search(r"\b(ago|since|after missing|has missed|missed|last|past|first|over the last)\b", before[-30:] + t[m.end():m.end() + 6], re.I):
            continue
        a, b, unit = _n(m.group(1)), _n(m.group(2)) if m.group(2) else None, UNIT[m.group(3).lower()]
        if a is None:
            continue
        if m.group(1).lower().strip() in ("a couple", "couple", "a couple of", "couple of") and not b:
            a, b = 2, 3
        if m.group(1).lower().strip() in ("a few", "few") and not b:
            a, b = 2, 4
        lo, hi = a * unit, (b or a) * unit
        if hi > 300 or lo < 1:
            continue
        kind = "reeval" if re.search(r"re-?evaluat", before, re.I) else "atleast" if re.search(r"at least|minimum", before, re.I) else "miss"
        return {"kind": kind, "lo": lo, "hi": hi}
    if OPEN.search(t) and re.search(r"return|out|timetable|timeline|sidelined", t, re.I):
        return {"kind": "open", "lo": None, "hi": None}
    return None


def word(text, day):
    """(status word, game date) for the next game, if the write-up gives one."""
    t = text.split(" Watch ")[0]
    if re.search(r"\b(?:to|won't|will not|didn't|did not|doesn't|does not|not) return (?:to|for the remainder)|remainder of [\w' ]*game|left [\w' ]*game", t, re.I):
        return None  # about a game already under way
    found = [(m.start(), m.group(0).lower()) for m in WORD_RE.finditer(t)]
    if not found:
        return None
    up = re.search(r"(upgraded|downgraded|changed) (?:\w+ )?to\b", t, re.I)
    pick = next((f for f in found if up and f[0] > up.start()), found[0])
    w = dict(WORDS)[pick[1]]
    if w == "available" and re.search(r"\b(not|won't|isn't|no longer)\b[^.]{0,25}" + re.escape(pick[1]), t, re.I):
        w = "out"
    if re.search(r"\b(season|preseason|summer league|playoffs?)\b", t[:pick[0] + 80], re.I) and not DAY_RE.search(t):
        return None
    dm = DAY_RE.search(t)
    if dm:
        k = DAYS.index(dm.group(1).lower())
        g = day + timedelta(days=(k - day.weekday()) % 7)
        if re.search(r"\b(last|this past)\s+" + dm.group(1), t, re.I) or re.search(dm.group(1) + r"'s [\w -]*(loss|win|victory|defeat)", t, re.I):
            return None  # about a game already played
    elif re.search(r"\btonight\b|\bthis evening\b", t, re.I):
        g = day
    else:
        return None
    return w, g.isoformat()


def source(text):
    for r in SRC:
        m = r.search(text)
        if m:
            g = [x for x in m.groups() if x]
            return f"{g[0]} ({g[1].strip()})" if len(g) > 1 else g[0]
    return None


def read(headline, published):
    day = et_day(published)
    out = {"day": day.isoformat()}
    tl, w = timeline(headline), word(headline, day)
    if tl:
        out["tl"] = tl
    if w:
        out["w"], out["g"] = w
    src = source(headline)
    if src and (tl or w):
        out["src"] = src
    return out if len(out) > 1 else None


# ---------------------------------------------------------------- stored news, fit and use
# fit() on 2026-27 through Dec 17 (questionable 49% is shown, but play_p keeps its 50% for it: the backtest
# found no gain from changing it). Share who played that game:
WORD_P = {"out": 0.113, "doubtful": 0.036, "questionable": 0.494, "probable": 0.859, "available": 0.937}
# log(days until he played again / stated days) ~ N(mu, sd): returns came about twice as late as reported
TL_FIT = {"reeval": (0.759, 0.696), "miss": (0.574, 0.696), "atleast": (0.662, 0.696)}
# Backtest (fit before Nov 21, tested on Nov 21 - Dec 17 injury reports, next 20 games each): log loss 0.643 -> 0.560;
# with a reported timeline 0.663 -> 0.504; with only a placeholder date 0.880 -> 0.745.
SEASON_P = 0.01
PATH = lambda season: OUT / str(season) / "news.json"  # noqa: E731


def load(season=nba_logs.CURRENT):
    p = PATH(season)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"seen": {}, "items": {}}


def save(store, season=nba_logs.CURRENT):
    PATH(season).write_text(json.dumps(store, separators=(",", ":")), encoding="utf-8")


def fetch(pid, since, pages=1):
    """[[news id, published, parsed]] of a player's RotoWire write-ups since a date (parsed only; text stays on ESPN)."""
    out = []
    for off in range(0, 50 * pages, 50):
        r = nba_logs.get(NEWS, {"playerId": pid, "limit": 50, "offset": off})
        f = (r or {}).get("feed") or []
        for x in f:
            if x.get("type") == "Rotowire" and x.get("published", "") >= since:
                p = read(x.get("headline") or "", x["published"])
                out.append([x["id"], x["published"], p])
        if len(f) < 50 or f[-1].get("published", "") < since:
            break
    return out


def collect(feed, season=nba_logs.CURRENT):
    """Fetch news for everyone on ESPN's injury report whose entry changed since the last fetch. Returns the store."""
    from concurrent.futures import ThreadPoolExecutor
    store = load(season)
    todo = [a for a, f in feed.items() if store["seen"].get(str(a)) != f.get("date")]
    since = SEASON_START.get(season, f"{season - 1}-09-20")
    with ThreadPoolExecutor(6) as ex:
        got = dict(zip(todo, ex.map(lambda a: fetch(a, since, pages=1 if str(a) in store["items"] else 8), todo)))
    for a, rows in got.items():
        have = {r[0] for r in store["items"].get(str(a), [])}
        new = [r for r in rows if r[0] not in have]
        if rows or str(a) not in store["items"]:
            store["items"][str(a)] = sorted(store["items"].get(str(a), []) + new, key=lambda r: r[1])
            store["seen"][str(a)] = feed[a].get("date")
    save(store, season)
    print(f"injury news: {len(todo)} players checked, {sum(len(v) for v in store['items'].values())} write-ups kept")
    return store


def current(store, pid, last_played, today, before=None):
    """What's known about his current absence: {"tl": latest timeline since his last game, with its day and source,
    "words": {game date: latest word}}. before: only write-ups published before this time (backtests)."""
    rows = [r for r in store["items"].get(str(pid), []) if r[2] and (before is None or r[1] < before)]
    said, words = None, {}
    for _, _, p in rows:
        if p["day"] < (last_played or "0"):
            continue
        if "tl" in p:
            said = {**p["tl"], "day": p["day"], "src": p.get("src")}  # "no timetable" replaces an older range
        if "w" in p and p["g"] >= today:
            words[p["g"]] = p["w"]
    tl = said if said and said["kind"] != "open" else None
    return {"tl": live_tl(tl, today), "said": said, "words": words}


def display(store, pid, last_played, today):
    """What the site shows: the latest reported timeline {kind, lo, hi, day, src}, the likely return range
    (middle half of fitted returns) or stale=1 once it has run out, and the next game's word {w, g}."""
    n = current(store, pid, last_played, today)
    out = {}
    if n["said"]:
        s = n["said"]
        out.update({k: s[k] for k in ("kind", "lo", "hi", "day")})
        if s.get("src"):
            out["src"] = s["src"]
        if s["kind"] in TL_FIT:
            if n["tl"]:
                out["range"] = [max(today, d) for d in likely_range(s)]
            else:
                out["stale"] = 1
    if n["words"]:
        g = min(n["words"])
        out.update({"w": n["words"][g], "g": g})
    return out or None


STALE = 0.5  # once half of such returns would have happened and he's still out, the timeline has run out


def back_by(tl, day):
    """Chance he's back by this date, from the reported timeline."""
    from math import erf, log, sqrt
    if tl["kind"] == "season":
        return SEASON_P
    mu, sd = TL_FIT[tl["kind"]]
    mid = (tl["lo"] + tl["hi"]) / 2
    x = max(0.5, (date.fromisoformat(day) - date.fromisoformat(tl["day"])).days + 0.5)
    return 0.5 * (1 + erf((log(x / mid) - mu) / (sd * sqrt(2))))


def live_tl(tl, today):
    """The timeline if it still applies today: not run out (backtest: past that point the return curve, which goes by
    games missed, does as well and doesn't make a return look certain)."""
    return tl if tl and (tl["kind"] == "season" or back_by(tl, today) < STALE) else None


def likely_range(tl):
    """(first, last) date of the middle half of returns for this timeline."""
    from math import exp
    if tl["kind"] == "season":
        return None
    mu, sd = TL_FIT[tl["kind"]]
    mid, d0 = (tl["lo"] + tl["hi"]) / 2, date.fromisoformat(tl["day"])
    return [(d0 + timedelta(days=round(mid * exp(mu + z * sd)))).isoformat() for z in (-0.674, 0.674)]


def outcomes(season):
    """({player: set of dates he played}, {player: {date: NBA team}}, {team: set of game dates}, last game date)."""
    logs = {**nba_logs.extra(season), **nba_logs.load(season)}
    played, team_of, team_days = {}, {}, {}
    for a, v in logs.items():
        for x in v["games"]:
            team_days.setdefault(x[2], set()).add(x[1])
            team_of.setdefault(int(a), {})[x[1]] = x[2]
            if x[3] and x[3] > 0:
                played.setdefault(int(a), set()).add(x[1])
    return played, team_of, team_days, max(d for s in team_days.values() for d in s)


def fit(store, season=nba_logs.CURRENT, until="9999", since="0"):
    """Game-day words: share who played that game (first time each word was given for it). Timelines: log(days until
    he played again / stated days) ~ normal per kind, fit with players not back yet as censored. Uses reports from
    [since, until) only, so a backtest can fit on the past and test on what came after."""
    import numpy as np
    from scipy import optimize, stats
    played, team_of, team_days, last = outcomes(season)
    last = min(last, until)

    def team_on(pid, d):
        g = team_of.get(pid) or {}
        return g[min(g, key=lambda x: abs((date.fromisoformat(x) - date.fromisoformat(d)).days))] if g else None
    words, seen = {}, set()
    for a, rows in store["items"].items():
        pid = int(a)
        for _, _, p in rows:
            if not p or "w" not in p or not (since <= p["day"] < until) or p["g"] > last or (pid, p["g"], p["w"]) in seen:
                continue
            seen.add((pid, p["g"], p["w"]))
            if p["g"] in team_days.get(team_on(pid, p["g"]), ()):
                words.setdefault(p["w"], []).append(p["g"] in played.get(pid, ()))
    tl, keep = {}, {}
    for a, rows in store["items"].items():
        pid = int(a)
        for _, _, p in rows:
            t = p and p.get("tl")
            if not t or t["kind"] in ("open", "season") or not (since <= p["day"] < until):
                continue
            k = (pid, t["kind"], t["lo"], t["hi"])
            if k in keep and (date.fromisoformat(p["day"]) - date.fromisoformat(keep[k])).days < 10:
                continue
            keep[k] = p["day"]
            ret = min((x for x in played.get(pid, ()) if p["day"] < x <= last), default=None)
            end = ret or last
            days = (date.fromisoformat(end) - date.fromisoformat(p["day"])).days + 0.5
            tl.setdefault(t["kind"], []).append((np.log(days / ((t["lo"] + t["hi"]) / 2)), ret is not None))
    kinds = sorted(tl)

    def nll(th):  # one spread shared by every kind, a center per kind
        sd = np.exp(th[-1])
        out = 0.0
        for i, k in enumerate(kinds):
            x = np.array([v for v, _ in tl[k]])
            back = np.array([b for _, b in tl[k]])
            out -= stats.norm.logpdf(x[back], th[i], sd).sum() + stats.norm.logsf(x[~back], th[i], sd).sum()
        return out + 0.5 * sum(t ** 2 for t in th[:-1]) / 1.0  # weak pull toward "as stated"
    th = optimize.minimize(nll, np.zeros(len(kinds) + 1), method="Nelder-Mead").x if kinds else []
    return {"words": {w: [round(float(np.mean(v)), 3), len(v)] for w, v in words.items()},
            "tl": {k: [round(float(th[i]), 3), round(float(np.exp(th[-1])), 3), len(tl[k])] for i, k in enumerate(kinds)}}


if __name__ == "__main__":
    s = load()
    print(json.dumps(fit(s), indent=1))
