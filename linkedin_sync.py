#!/usr/bin/env python3
"""linkedin_sync.py — LinkedIn → jobs.json auto-sync for GTechJobs.

Runs two ways:
  * GitHub Actions (recommended): plain `requests` calls to LinkedIn's guest
    jobs API. GitHub's runner IPs are usually fresh enough to pass; a small
    retry/backoff handles the occasional 429.
  * Local dev: `--browser` mode replays scripts/portal/data/li_raw.jsonl
    (collected with a real browser, since LinkedIn blocks datacenter curl).

Rules:
  * Only Ahmedabad / Vadodara / Remote (Gujarat area) IT roles are kept.
  * Deduped by LinkedIn job-posting URN — a posting is never added twice.
  * LinkedIn postings older than PRUNE_DAYS (30) are pruned: LinkedIn removes
    stale postings, so the portal must too.
  * Curated jobs (source != linkedin) are never touched or pruned.
  * The jobs.json "companies" map gains an entry for each new LinkedIn company.

After the sync this script exits 0 even if LinkedIn was unreachable (the
workflow then commits nothing) — an outage should not fail the pipeline.
"""
import json, re, sys, time, datetime, pathlib
import urllib.request, urllib.error, urllib.parse

HERE = pathlib.Path(__file__).resolve().parent
JF = HERE / "jobs.json"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
PRUNE_DAYS = 30
KEYWORDS = ["software developer", "web developer", "python", "react developer",
            "data analyst", "devops", "QA", "fresher"]
CITIES = ["Ahmedabad", "Vadodara"]

CITY_MAP = [("ahmedabad", "Ahmedabad"), ("gandhinagar", "Ahmedabad"),
            ("vadodara", "Vadodara"), ("baroda", "Vadodara"),
            ("remote", "Remote"), ("hybrid", "Remote")]
IT_PAT = re.compile(r"developer|engineer|software|programmer|analyst|qa|tester|"
                    r"devops|data|cloud|admin|program manager|scrum|business analyst|"
                    r"ui/?ux|designer|full ?stack|flutter|react|angular|python|java|"
                    r"\.net|php|node|android|ios|machine learning|ai\b", re.I)
NOT_IT_PAT = re.compile(r"sales|marketing|hr |recruiter|accountant|finance|"
                        r"nurse|teacher|civil|mechanical|electrical", re.I)
FRESHER_PAT = re.compile(r"\b(intern|trainee|fresher|graduate|junior|entry[ -]level)\b", re.I)
SENIOR_PAT = re.compile(r"\b(senior|sr\.?|lead|principal|staff|architect|manager|head)\b", re.I)


def city_of(loc):
    low = loc.lower()
    for k, v in CITY_MAP:
        if k in low:
            return v
    return None


def skills_of(title, kw):
    found = []
    for k, v in [("react", "React"), ("angular", "Angular"), ("flutter", "Flutter"),
                  ("python", "Python"), ("java", "Java"), (".net", ".NET"),
                  ("node", "Node.js"), ("php", "PHP"), ("devops", "DevOps"),
                  ("aws", "AWS"), ("azure", "Azure"), ("data", "Data"),
                  ("qa", "QA"), ("testing", "QA"), ("full stack", "Full Stack"),
                  ("machine learning", "Machine Learning"), ("android", "Android"),
                  ("ios", "iOS"), ("cloud", "Cloud"), ("ui/ux", "UI/UX")]:
        if k in title.lower() and v not in found:
            found.append(v)
    if not found and kw.title() not in found:
        found.append(kw.title() if kw not in ("IT jobs",) else "IT")
    return found or ["IT"]


def level_of(title):
    if FRESHER_PAT.search(title) and not SENIOR_PAT.search(title):
        return "0-1 yrs"
    if SENIOR_PAT.search(title):
        return "5-10 yrs"
    return "1-5 yrs"


def fetch_li(kw, city, attempt=0):
    """One guest-API query; returns raw card dicts. Retries once on 429."""
    q = urllib.parse.quote(kw)
    loc = urllib.parse.quote(city + ", Gujarat, India")
    url = (f"https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search"
           f"?keywords={q}&location={loc}&f_TPR=r2592000&sortBy=DD&start=0")
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept-Language": "en-US,en;q=0.9"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            html = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code == 429 and attempt < 2:
            time.sleep(20 * (attempt + 1))
            return fetch_li(kw, city, attempt + 1)
        raise
    cards = []
    urn_re = re.compile(r'data-entity-urn="(urn:li:jobPosting:\d+)"')
    block_re = re.compile(
        r'<div[^>]*base-search-card[^>]*data-entity-urn="[^"]*"[^>]*>(.*?)</li>', re.S)
    for m in block_re.finditer(html):
        blk, urn = m.group(1), m.group(0)
        um = urn_re.search(urn)
        if not um:
            continue
        def grab(pat):
            g = re.search(pat, blk)
            return g.group(1).strip() if g else ""
        cards.append({
            "u": um.group(1),
            "t": grab(r'class="base-search-card__title"[^>]*>\s*([^<]+)'),
            "c": grab(r'class="base-search-card__subtitle"[^>]*>\s*([^<]+)'),
            "l": grab(r'class="job-search-card__location"[^>]*>\s*([^<]+)'),
            "d": grab(r'<time[^>]+datetime="([^"]+)"'),
            "a": grab(r'class="base-card__full-link"[^>]+href="([^"]+)"'),
        })
    return cards


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "direct"
    data = json.loads(JF.read_text())
    jobs, companies = data["jobs"], data["companies"]
    now = datetime.datetime.now(datetime.timezone.utc)

    batches = []
    if mode == "--browser":          # replay browser-collected raw data
        src = HERE / "scripts/portal/data/li_raw.jsonl"
        if src.exists():
            for line in src.read_text().splitlines():
                try:
                    batches.append(json.loads(line))
                except Exception:
                    pass
        else:
            print("no li_raw.jsonl to replay", file=sys.stderr)
    else:                             # direct HTTP from this machine/runner
        ok = fail = 0
        for city in CITIES:
            for kw in KEYWORDS:
                try:
                    cards = fetch_li(kw, city)
                    batches.append({"kw": kw, "loc": city, "cards": cards})
                    ok += 1
                    print(f"  {kw} @ {city}: {len(cards)}", flush=True)
                except Exception as e:
                    fail += 1
                    print(f"  {kw} @ {city}: FAILED ({e})", flush=True)
                time.sleep(4)         # be polite, avoid rate limits
        print(f"queries ok={ok} failed={fail}")
        if fail == len(KEYWORDS) * len(CITIES):
            print("LinkedIn unreachable from this IP — keeping jobs.json as-is.",
                  file=sys.stderr)
            return 0                   # don't fail the workflow

    seen = {j.get("liUrn") for j in jobs if j.get("liUrn")}
    added = 0
    for b in batches:
        kw = b["kw"]
        for c in b.get("cards", []):
            key = re.sub(r"^urn:li:jobPosting:", "", c.get("u") or "")
            if not key or key in seen:
                continue
            seen.add(key)
            title = (c.get("t") or "").strip()
            comp = (c.get("c") or "").strip() or "Unknown"
            if not title:
                continue
            city = city_of(c.get("l") or "")
            if not city:
                continue
            if not IT_PAT.search(title) or NOT_IT_PAT.search(title):
                continue
            d = c.get("d") or ""
            try:
                posted = datetime.datetime.fromisoformat(d).replace(tzinfo=datetime.timezone.utc)
                if (now - posted).days > PRUNE_DAYS:
                    continue
            except Exception:
                posted = now
            jid = ("L" + key[-8:]) if key.isdigit() else "L" + re.sub(r"\W", "", key)[:8]
            apply_url = (c.get("a") or "").split("?")[0]
            if not apply_url.startswith("http"):
                apply_url = "https://www.linkedin.com/jobs/"
            fresh = bool(FRESHER_PAT.search(title)) and not SENIOR_PAT.search(title)
            jobs.append({
                "id": jid, "title": title, "company": comp, "city": city,
                "salary": "", "experience": "fresher" if fresh else "experienced",
                "level": level_of(title),
                "skills": skills_of(title, kw),
                "summary": f"Live posting synced from LinkedIn — {(c.get('l') or '').strip()}. "
                           "Click Apply to view the full description and apply on LinkedIn.",
                "applyUrl": apply_url,
                "postedIso": posted.strftime("%Y-%m-%d"),
                "source": "linkedin", "liUrn": key, "active": True,
            })
            companies.setdefault(comp, {"city": city, "logo": comp[:2].upper(),
                                        "color": "#38bdf8", "careers": apply_url,
                                        "website": apply_url})
            added += 1

    kept, pruned = [], 0
    li_comps = {j["company"] for j in jobs if j.get("source") == "linkedin"}
    for j in jobs:
        if j.get("source") == "linkedin":
            try:
                p = datetime.datetime.fromisoformat(j["postedIso"]).replace(tzinfo=datetime.timezone.utc)
                if (now - p).days > PRUNE_DAYS:
                    pruned += 1
                    continue
            except Exception:
                pass
        kept.append(j)
    jobs = kept
    li_comps_after = {j["company"] for j in jobs if j.get("source") == "linkedin"}
    for comp in li_comps - li_comps_after:      # drop companies with no LI jobs left
        if comp not in {x["company"] for x in jobs}:
            companies.pop(comp, None)

    data["lastSynced"] = now.strftime("%Y-%m-%d %H:%M UTC")
    data["jobs"], data["companies"] = jobs, companies
    JF.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    print(f"added={added} pruned={pruned} total={len(jobs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
