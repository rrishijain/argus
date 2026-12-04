#!/usr/bin/env python3
"""Ad Studio: render a fresh set of ads with KIE and push them to Meta as PAUSED drafts.

Two tasks, both driven by the console (lib/adStudio.ts spawns this detached):

    generate  copy from the brand file + one KIE nano-banana-2 render per ad,
              written progressively so the overlay shows each ad as it lands
    publish   campaign + ad set + one ad per creative, ALL status PAUSED.
              Page, Instagram account, lead form and targeting are cloned from
              a reference ad set in the account, so nothing is guessed.

Keys never leave this process. Resolution order (first hit wins):
    process env -> argus/.env -> ~/.claude/.env -> the Ads project .env
    (AD_STUDIO_META_ENV, default "~/Desktop/DS Company Details/Ads/.env")
    KIE:  KIE_API_KEY
    Meta: META_ADS_SYSTEM_USER_TOKEN (or META_ACCESS_TOKEN), META_AD_ACCOUNT_ID
          (default act_381390356801519), AD_STUDIO_REFERENCE_ADSET_ID optional

AD_STUDIO_MOCK=1 renders local placeholder art and fakes Meta ids: no network.

    python3 scripts/ad_studio.py --credits
    python3 scripts/ad_studio.py --task generate --batch <id> --vault <vault> [--count 4] [--topic "..."]
    python3 scripts/ad_studio.py --task publish  --batch <id> --vault <vault> [--plan]
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures as cf
import datetime as dt
import json
import os
import pathlib
import random
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
KIE = "https://api.kie.ai"
GRAPH = "https://graph.facebook.com/v21.0"
DEFAULT_ACCOUNT = "act_381390356801519"
KIE_MODEL = "nano-banana-2"  # CLAUDE.md: the cheaper model stutters on long strings
MAX_ADS = 6


# --- env ---------------------------------------------------------------------

def _read_env(path: pathlib.Path) -> dict:
    out = {}
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            if k.startswith("export "):
                k = k[len("export "):].strip()
            out[k] = v.strip().strip("\"'")
    except OSError:
        pass
    return out


def env_chain() -> dict:
    ads_env = os.environ.get("AD_STUDIO_META_ENV") or str(pathlib.Path.home() / "Desktop" / "DS Company Details" / "Ads" / ".env")
    merged: dict = {}
    for p in (pathlib.Path(os.path.expanduser(ads_env)), pathlib.Path.home() / ".claude" / ".env", ROOT / ".env"):
        merged.update(_read_env(p))
    merged.update({k: v for k, v in os.environ.items() if v})
    return merged


def mock() -> bool:
    return os.environ.get("AD_STUDIO_MOCK") == "1"


# --- io ----------------------------------------------------------------------

def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(p: pathlib.Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


_WRITE_LOCK = threading.Lock()


def write_json(p: pathlib.Path, data) -> None:
    """Atomic replace; serialised because render threads share one manifest."""
    with _WRITE_LOCK:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f".{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(p)


def http(method: str, url: str, headers=None, body=None, timeout=60):
    data = None
    h = dict(headers or {})
    if isinstance(body, dict):
        data = json.dumps(body).encode()
        h.setdefault("Content-Type", "application/json")
    elif isinstance(body, (bytes, str)):
        data = body.encode() if isinstance(body, str) else body
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            ctype = r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:600]
        raise RuntimeError(f"HTTP {e.code} from {urllib.parse.urlsplit(url).netloc}: {redact(detail)}") from None
    return json.loads(raw) if "json" in ctype or raw[:1] in (b"{", b"[") else raw


def redact(text: str) -> str:
    text = re.sub(r"EAA[A-Za-z0-9]{10,}", "<token>", text)
    return re.sub(r"(access_token=)[^&\s\"]+", r"\1<token>", text)


# --- brand + copy --------------------------------------------------------------
# The brand file holds every claim an ad may make. Rishi edits it; the studio
# never invents a number. Seeded on first run, marked "review": true until he
# has checked it.

DEFAULT_BRAND = {
    "review": True,
    "brand": "Digital Scholar",
    "handle": "@rrishijain",
    "offer": "4-Month Agentic AI Digital Marketing Program",
    "short_offer": "Agentic AI Digital Marketing",
    "batch_date": "2026-12-19",
    "format": "Chennai classroom + live online",
    "proof": "",
    "cta": "Apply now",
    "landing_url": "",
    "default_count": 4,
    "palette_words": "warm ivory, deep ink navy, one electric coral accent",
    "angles": [
        {"key": "deadline", "headline": "Next batch starts {batch_day}", "sub": "Seats are filling for the {short_offer} program",
         "primary": "The {batch_day} batch of the {offer} is filling up. {format}. Build real AI agents that run your marketing, not just prompts. Apply today and talk to a counsellor.",
         "description": "{format}"},
        {"key": "shift", "headline": "Stop running ads. Start running agents.", "sub": "Learn to build the AI agents that do the work",
         "primary": "Marketing is moving from tools to agents. In the {offer} you build agents for research, content and ads, then put them to work on real campaigns. Next batch: {batch_day}.",
         "description": "Next batch {batch_day}"},
        {"key": "career", "headline": "Your next promotion runs on AI", "sub": "4 months. Real projects. Agentic AI skills.",
         "primary": "Recruiters want marketers who can ship with AI. The {offer} gets you there in 4 months with hands-on projects and live mentoring. {format}.",
         "description": "4 months, hands-on"},
        {"key": "build", "headline": "Build your own AI marketing team", "sub": "Agents for content, ads and research",
         "primary": "Imagine an AI team that researches, writes and launches campaigns while you steer. That is what you build in the {offer}. Batch starts {batch_day}.",
         "description": "Agents you build yourself"},
        {"key": "question", "headline": "Still doing marketing by hand?", "sub": "Learn the agentic way in 4 months",
         "primary": "If your week is spent on repetitive marketing tasks, the {offer} shows you how to hand them to AI agents and focus on strategy. {format}. Next batch {batch_day}.",
         "description": "{format}"},
        {"key": "proof", "headline": "Learn from operators, not theory", "sub": "{proof_or_offer}",
         "primary": "Taught by people who run AI-first marketing every day. The {offer}: live classes, real campaigns, agent projects. Batch starts {batch_day}.",
         "description": "Batch starts {batch_day}"},
    ],
    "styles": [
        {"key": "editorial", "label": "Editorial",
         "prompt": "premium editorial magazine layout, warm ivory paper background, huge bold serif headline in deep ink navy, a thin coral rule, soft natural light, generous negative space"},
        {"key": "neon", "label": "Midnight",
         "prompt": "dark midnight navy background with soft glowing coral and cyan light trails forming an abstract neural network, crisp bold white sans-serif headline, cinematic depth"},
        {"key": "split", "label": "Split",
         "prompt": "bold two-tone split composition, left half solid coral, right half a confident young Indian professional working on a laptop in a bright modern classroom, clean white sans-serif headline across the split"},
        {"key": "glass", "label": "Glass",
         "prompt": "frosted glass cards floating over a soft gradient of sunrise peach and lavender, 3D rendered, an AI agent dashboard shown on the glass, large clean dark headline"},
    ],
}


def load_brand(vault: pathlib.Path) -> dict:
    p = vault / "system" / "ad-studio" / "brand.json"
    b = read_json(p)
    if not b:
        write_json(p, DEFAULT_BRAND)
        b = DEFAULT_BRAND
    return {**DEFAULT_BRAND, **b}


def batch_day(iso: str) -> str:
    try:
        d = dt.date.fromisoformat(iso)
        return f"{d.day} {d.strftime('%b')}"
    except ValueError:
        return iso


def fill(text: str, brand: dict) -> str:
    vals = {
        "offer": brand["offer"], "short_offer": brand["short_offer"], "format": brand["format"],
        "batch_day": batch_day(brand["batch_date"]), "proof_or_offer": brand.get("proof") or brand["short_offer"],
    }
    return re.sub(r"\{(\w+)\}", lambda m: vals.get(m.group(1), m.group(0)), text)


def plan_ads(brand: dict, count: int, topic: str = "", seed: int | None = None) -> list:
    rng = random.Random(seed)
    angles = list(brand["angles"])
    styles = list(brand["styles"])
    if not brand.get("proof"):
        angles = [a for a in angles if a["key"] != "proof"] or angles
    rng.shuffle(angles)
    ads = []
    for i in range(count):
        a = angles[i % len(angles)]
        s = styles[i % len(styles)]
        headline = fill(a["headline"], brand)
        sub = fill(a["sub"], brand)
        ads.append({
            "n": i + 1,
            "angle": a["key"],
            "style": s["key"],
            "style_label": s["label"],
            "headline": headline,
            "sub": sub,
            "primary_text": fill(a["primary"], brand),
            "description": fill(a.get("description", ""), brand),
            "cta": brand["cta"],
            "prompt": image_prompt(brand, s, headline, sub, topic),
            "status": "queued",
            "image": None,
            "error": "",
        })
    return ads


def image_prompt(brand: dict, style: dict, headline: str, sub: str, topic: str) -> str:
    # never hex codes: image models render them as literal text (CLAUDE.md)
    focus = f" The ad is about: {topic}." if topic else ""
    return (
        f"A scroll-stopping Instagram feed ad, 4:5 portrait, for {brand['brand']}'s {brand['offer']}.{focus} "
        f"Style: {style['prompt']}. Colour mood: {brand['palette_words']}. "
        f"Render this exact headline, spelled exactly, large and legible: \"{headline}\". "
        f"Below it, smaller, render exactly: \"{sub}\". "
        f"Add a small rounded button reading exactly \"{brand['cta']}\" and a small wordmark \"{brand['brand']}\" in a corner. "
        "Only these texts, no other words, no extra letters, no watermarks, no logos of other companies. "
        "Professional art direction, sharp typography, balanced layout, high detail."
    )


# --- KIE -----------------------------------------------------------------------

def kie_key(env: dict) -> str:
    k = env.get("KIE_API_KEY") or env.get("KIE_KEY") or ""
    if not k and not mock():
        raise RuntimeError("KIE_API_KEY is not set (argus/.env or ~/.claude/.env)")
    return k


def kie_credits(env: dict):
    if mock():
        return 999.0
    j = http("GET", f"{KIE}/api/v1/chat/credit", headers={"Authorization": f"Bearer {kie_key(env)}"})
    return j.get("data") if isinstance(j, dict) else None


def kie_render(env: dict, prompt: str, dest: pathlib.Path, timeout_s: int = 240) -> None:
    if mock():
        mock_image(prompt, dest)
        return
    key = kie_key(env)
    h = {"Authorization": f"Bearer {key}"}
    body = {"model": KIE_MODEL, "input": {"prompt": prompt, "aspect_ratio": "4:5", "resolution": "1K", "output_format": "png"}}
    j = http("POST", f"{KIE}/api/v1/jobs/createTask", headers=h, body=body)
    task = (j.get("data") or {}).get("taskId") if isinstance(j, dict) else None
    if not task:
        raise RuntimeError(f"KIE createTask failed: {str(j)[:200]}")
    t0 = time.time()
    wait = 3.0
    while time.time() - t0 < timeout_s:
        time.sleep(wait)
        wait = min(wait * 1.3, 8.0)
        r = http("GET", f"{KIE}/api/v1/jobs/recordInfo?taskId={urllib.parse.quote(task)}", headers=h)
        d = (r or {}).get("data") or {}
        state = str(d.get("state", "")).lower()
        if state == "success":
            res = d.get("resultJson")
            res = json.loads(res) if isinstance(res, str) else (res or {})
            urls = res.get("resultUrls") or []
            if not urls:
                raise RuntimeError("KIE finished without an image URL")
            raw = http("GET", urls[0], timeout=120)
            if not isinstance(raw, bytes):
                raise RuntimeError("KIE image download was not binary")
            dest.write_bytes(raw)
            return
        if state in ("fail", "failed", "error"):
            raise RuntimeError(f"KIE render failed: {d.get('failMsg') or d.get('failCode') or 'unknown'}")
    raise RuntimeError(f"KIE render timed out after {timeout_s}s")


def mock_image(prompt: str, dest: pathlib.Path) -> None:
    head = re.search(r'headline, spelled exactly, large and legible: "([^"]+)"', prompt)
    text = head.group(1) if head else "Ad"
    try:
        from PIL import Image, ImageDraw
        img = Image.new("RGB", (864, 1080), (250, 244, 233))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, 864, 18], fill=(255, 107, 87))
        y = 380
        for line in re.findall(r".{1,22}(?:\s|$)", text):
            d.text((60, y), line.strip(), fill=(24, 30, 58))
            y += 40
        d.text((60, 1000), "MOCK RENDER", fill=(150, 140, 160))
        img.save(dest, "PNG")
    except ImportError:  # 1x1 png
        dest.write_bytes(base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="))
    time.sleep(float(os.environ.get("AD_STUDIO_MOCK_DELAY", "0.4")))


# --- tasks ---------------------------------------------------------------------

def batch_dir(vault: pathlib.Path, batch: str) -> pathlib.Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", batch):
        raise SystemExit("bad batch id")
    return vault / "system" / "ad-studio" / "batches" / batch


def task_generate(vault: pathlib.Path, batch: str, count: int, topic: str) -> int:
    env = env_chain()
    brand = load_brand(vault)
    bdir = batch_dir(vault, batch)
    mpath = bdir / "manifest.json"
    man = read_json(mpath) or {}
    ads = plan_ads(brand, max(1, min(count, MAX_ADS)), topic)
    man.update({
        "id": batch, "status": "rendering", "phase": "Writing copy and art direction",
        "created_at": man.get("created_at") or now_iso(), "updated_at": now_iso(),
        "topic": topic, "model": KIE_MODEL if not mock() else "mock", "mock": mock(),
        "brand_review": bool(brand.get("review")), "offer": brand["offer"], "ads": ads, "meta": None, "error": "",
    })
    try:
        man["credits_before"] = kie_credits(env)
    except Exception as e:  # credits are nice-to-have; a bad key shows up on render
        man["credits_before"] = None
        man["phase"] = f"Credit check failed: {e}"
    write_json(mpath, man)

    def one(ad):
        ad["status"] = "rendering"
        ad["started_at"] = now_iso()
        write_json(mpath, man)
        dest = bdir / f"ad-{ad['n']}.png"
        try:
            kie_render(env, ad["prompt"], dest)
            ad["image"] = dest.name
            ad["status"] = "ready"
        except Exception as e:
            ad["status"] = "failed"
            ad["error"] = redact(str(e))[:300]
        ad["finished_at"] = now_iso()
        man["updated_at"] = now_iso()
        write_json(mpath, man)

    man["phase"] = f"Rendering {len(ads)} ads with {man['model']}"
    write_json(mpath, man)
    with cf.ThreadPoolExecutor(max_workers=min(4, len(ads))) as pool:
        list(pool.map(one, ads))

    ok = sum(1 for a in ads if a["status"] == "ready")
    try:
        man["credits_after"] = kie_credits(env)
    except Exception:
        man["credits_after"] = None
    man["status"] = "ready" if ok else "failed"
    man["phase"] = f"{ok} of {len(ads)} ads ready" if ok else "Every render failed"
    man["error"] = "" if ok else (ads[0].get("error") or "render failed")
    man["updated_at"] = now_iso()
    write_json(mpath, man)
    return 0 if ok else 1


def meta_env(env: dict) -> tuple:
    token = env.get("META_ADS_SYSTEM_USER_TOKEN") or env.get("META_ACCESS_TOKEN") or ""
    acct = env.get("AD_STUDIO_AD_ACCOUNT_ID") or env.get("META_AD_ACCOUNT_ID") or DEFAULT_ACCOUNT
    acct = acct.split(",")[0].strip()
    if not acct.startswith("act_"):
        acct = f"act_{acct}"
    return token, acct


class Graph:
    def __init__(self, token: str):
        self.token = token
        self.n = 0

    def get(self, path: str, **params):
        if mock():
            return {"data": []}
        q = urllib.parse.urlencode({k: (json.dumps(v) if isinstance(v, (list, dict)) else v) for k, v in params.items()})
        return http("GET", f"{GRAPH}/{path}?{q}", headers={"Authorization": f"Bearer {self.token}"})

    def post(self, path: str, **fields):
        if mock():
            self.n += 1
            if path.endswith("adimages"):
                name = next(iter(fields.get("_names", ["img"])))
                return {"images": {name: {"hash": f"mockhash{self.n}"}}}
            return {"id": f"9{self.n:014d}"}
        form = {k: (json.dumps(v) if isinstance(v, (list, dict)) else str(v)) for k, v in fields.items() if not k.startswith("_")}
        return http("POST", f"{GRAPH}/{path}", headers={"Authorization": f"Bearer {self.token}",
                                                         "Content-Type": "application/x-www-form-urlencoded"},
                    body=urllib.parse.urlencode(form))


def find_reference(g: Graph, acct: str, env: dict) -> dict:
    """Clone page, IG account, lead form and targeting from a real DS4M lead ad set."""
    if mock():
        return {"adset_id": "mock_adset", "adset_name": "DS4M mock reference", "campaign_objective": "OUTCOME_LEADS",
                "optimization_goal": "LEAD_GENERATION", "billing_event": "IMPRESSIONS", "destination_type": "ON_AD",
                "promoted_object": {"page_id": "mock_page"}, "targeting": {"geo_locations": {"countries": ["IN"]}},
                "page_id": "mock_page", "instagram_user_id": None, "lead_gen_form_id": "mock_form",
                "cta_type": "SIGN_UP", "link": "http://fb.me/", "budget_paise": 100000}
    fields = "id,name,effective_status,optimization_goal,billing_event,destination_type,promoted_object,targeting,daily_budget,campaign{objective,daily_budget}"
    ref_id = env.get("AD_STUDIO_REFERENCE_ADSET_ID")
    if ref_id:
        sets = [g.get(ref_id, fields=fields)]
    else:
        sets = (g.get(f"{acct}/adsets", fields=fields, limit=100,
                      filtering=[{"field": "name", "operator": "CONTAIN", "value": "DS4M"}]) or {}).get("data", [])
        sets.sort(key=lambda s: (s.get("effective_status") != "ACTIVE", s.get("destination_type") != "ON_AD"))
    for s in sets:
        po = s.get("promoted_object") or {}
        if not po.get("page_id"):
            continue
        ads = (g.get(f"{s['id']}/ads", fields="creative{object_story_spec,instagram_user_id,actor_id}", limit=10) or {}).get("data", [])
        for ad in ads:
            cr = ad.get("creative") or {}
            oss = cr.get("object_story_spec") or {}
            ld = oss.get("link_data") or (oss.get("video_data") or {})
            cta = ld.get("call_to_action") or {}
            form = (cta.get("value") or {}).get("lead_gen_form_id")
            if s.get("destination_type") == "ON_AD" and not form:
                continue
            camp = s.get("campaign") or {}
            budget = int(s.get("daily_budget") or camp.get("daily_budget") or 100000)
            return {
                "adset_id": s["id"], "adset_name": s.get("name"), "campaign_objective": camp.get("objective") or "OUTCOME_LEADS",
                "optimization_goal": s.get("optimization_goal"), "billing_event": s.get("billing_event") or "IMPRESSIONS",
                "destination_type": s.get("destination_type"), "promoted_object": po, "targeting": s.get("targeting") or {},
                "page_id": oss.get("page_id") or po["page_id"],
                "instagram_user_id": oss.get("instagram_user_id") or cr.get("instagram_user_id"),
                "lead_gen_form_id": form, "cta_type": cta.get("type") or "SIGN_UP",
                "link": ld.get("link") or "http://fb.me/", "budget_paise": min(budget, 150000),
            }
    raise RuntimeError("No DS4M ad set with a page and lead form found to copy from. Set AD_STUDIO_REFERENCE_ADSET_ID.")


def task_publish(vault: pathlib.Path, batch: str, plan_only: bool) -> int:
    env = env_chain()
    bdir = batch_dir(vault, batch)
    mpath = bdir / "manifest.json"
    man = read_json(mpath)
    if not man:
        raise SystemExit("no such batch")
    ready = [a for a in man.get("ads", []) if a.get("status") == "ready" and a.get("image")]
    meta = {"status": "running", "phase": "Finding a reference DS4M ad set", "started_at": now_iso(),
            "plan_only": plan_only, "mock": mock(), "campaign_id": None, "adset_id": None, "ads": [], "error": "", "url": None}
    man["meta"] = meta
    write_json(mpath, man)
    try:
        if not ready:
            raise RuntimeError("No rendered ads to publish")
        token, acct = meta_env(env)
        if not token and not mock():
            raise RuntimeError("META_ADS_SYSTEM_USER_TOKEN not found (Ads project .env or ~/.claude/.env)")
        g = Graph(token)
        ref = find_reference(g, acct, env)
        meta["reference"] = {k: ref[k] for k in ("adset_id", "adset_name", "page_id", "lead_gen_form_id", "optimization_goal", "destination_type")}
        stamp = dt.datetime.now().strftime("%d%b_%H%M")
        names = {"campaign": f"ARGUS_AdStudio_{stamp}", "adset": f"ARGUS_AdStudio_{stamp}_AS"}
        meta["names"] = names
        meta["account"] = acct
        if plan_only:
            meta.update(status="planned", phase=f"Would create 1 campaign, 1 ad set, {len(ready)} ads in {acct}, all PAUSED")
            write_json(mpath, man)
            return 0

        meta["phase"] = "Creating PAUSED campaign"
        write_json(mpath, man)
        camp = g.post(f"{acct}/campaigns", name=names["campaign"], objective=ref["campaign_objective"], status="PAUSED",
                      special_ad_categories=[], buying_type="AUCTION", daily_budget=ref["budget_paise"],
                      bid_strategy="LOWEST_COST_WITHOUT_CAP")
        meta["campaign_id"] = camp["id"]

        meta["phase"] = "Creating PAUSED ad set (targeting copied)"
        write_json(mpath, man)
        adset_fields = {"name": names["adset"], "campaign_id": camp["id"], "status": "PAUSED",
                        "optimization_goal": ref["optimization_goal"], "billing_event": ref["billing_event"],
                        "promoted_object": ref["promoted_object"], "targeting": ref["targeting"]}
        if ref.get("destination_type"):
            adset_fields["destination_type"] = ref["destination_type"]
        adset = g.post(f"{acct}/adsets", **adset_fields)
        meta["adset_id"] = adset["id"]

        for a in ready:
            meta["phase"] = f"Uploading ad {a['n']} of {len(ready)}"
            write_json(mpath, man)
            img_name = f"argus_{batch}_{a['n']}.png"
            raw = (bdir / a["image"]).read_bytes()
            up = g.post(f"{acct}/adimages", bytes=base64.b64encode(raw).decode(), name=img_name, _names=[img_name])
            img_hash = next(iter(up["images"].values()))["hash"]
            cta = {"type": ref["cta_type"]}
            if ref.get("lead_gen_form_id"):
                cta["value"] = {"lead_gen_form_id": ref["lead_gen_form_id"]}
            link_data = {"image_hash": img_hash, "message": a["primary_text"], "name": a["headline"],
                         "description": a.get("description") or "", "link": ref["link"], "call_to_action": cta}
            oss = {"page_id": ref["page_id"], "link_data": link_data}
            if ref.get("instagram_user_id"):
                oss["instagram_user_id"] = ref["instagram_user_id"]
            cr = g.post(f"{acct}/adcreatives", name=f"{names['campaign']}_C{a['n']}", object_story_spec=oss)
            ad = g.post(f"{acct}/ads", name=f"{names['campaign']}_Ad{a['n']}_{a['angle']}", adset_id=adset["id"],
                        creative={"creative_id": cr["id"]}, status="PAUSED")
            meta["ads"].append({"n": a["n"], "ad_id": ad["id"], "creative_id": cr["id"]})
            write_json(mpath, man)

        num = acct.replace("act_", "")
        meta["url"] = f"https://adsmanager.facebook.com/adsmanager/manage/ads?act={num}&selected_campaign_ids={camp['id']}"
        meta.update(status="done", phase=f"Campaign, ad set and {len(meta['ads'])} ads created, all PAUSED", finished_at=now_iso())
        write_json(mpath, man)
        return 0
    except Exception as e:
        meta.update(status="failed", error=redact(str(e))[:400], phase="Meta push failed", finished_at=now_iso())
        write_json(mpath, man)
        return 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="ARGUS Ad Studio")
    ap.add_argument("--task", choices=["generate", "publish"])
    ap.add_argument("--batch")
    ap.add_argument("--vault", default=str(ROOT / "starter-vault"))
    ap.add_argument("--count", type=int, default=0)
    ap.add_argument("--topic", default="")
    ap.add_argument("--plan", action="store_true", help="publish: find the reference and print the plan, write nothing to Meta")
    ap.add_argument("--credits", action="store_true", help="print the KIE credit balance and exit")
    a = ap.parse_args(argv)
    if a.credits:
        print(f"KIE credits: {kie_credits(env_chain())}")
        return 0
    if not a.task or not a.batch:
        ap.error("--task and --batch are required")
    vault = pathlib.Path(a.vault).expanduser().resolve()
    if a.task == "generate":
        count = a.count or int(load_brand(vault).get("default_count") or 4)
        return task_generate(vault, a.batch, count, a.topic[:200])
    return task_publish(vault, a.batch, a.plan)


if __name__ == "__main__":
    sys.exit(main())
