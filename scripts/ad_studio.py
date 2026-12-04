#!/usr/bin/env python3
"""Ad Studio: render a fresh set of ads with KIE and push them to Meta as PAUSED drafts.

Two tasks, both driven by the console (lib/adStudio.ts spawns this detached):

    generate  copy from the brand file + KIE nano-banana-pro renders (post 1:1 + story 9:16)
              per ad, with Rishi's real headshot as the face reference,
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
KIE_MODEL = "nano-banana-pro"  # Format2 recipe (3 Dec 2026); brand.json "model" overrides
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

BRAND_VERSION = 3  # v3: Chennai DS4M account + ad set per batch; v2 (4 Dec 2026): Format2 recipe, Rishi's face, nano-banana-pro, post + story

DEFAULT_BRAND = {
    "version": BRAND_VERSION,
    "review": True,
    "brand": "Digital Scholar",
    "handle": "@rrishijain",
    "offer": "4-Month Agentic AI Digital Marketing Program",
    "short_offer": "Agentic AI Digital Marketing",
    "batch_date": "2026-12-19",
    "format": "Chennai classroom or live on Zoom",
    "proof": "",
    "cta": "Apply now",
    "landing_url": "",
    "default_count": 4,
    # Meta: the 4-Month Chennai lead ads run in this account (DS4M_FlowStatics_LeadGen_Chennai, ABO).
    # The push copies page, lead form and targeting from the best-matching ad set:
    # on-form lead gen first, then the first name fragment that matches, active first.
    "meta_account": "act_381390356801519",
    "reference_names": ["AdSet_Exp_Format", "DS4M_FlowStatics", "Chennai40km", "DS4M"],
    "adset_daily_budget_paise": 100000,  # ₹1,000/day per test ad set, as in the creative loop (fallback only)
    # Rishi, 4 Dec 2026: every batch lands in this one standing campaign, ads pushed as they render
    "argus_campaign": "ARGUS Creatives",
    "auto_push_to_meta": True,
    "campaign_prefix": "DS4M_ARGUS_Creatives",
    # --- the creative recipe (Ads/Meta Ads/DS 4 Months Static Ads/kie, Format2, 3 Dec 2026) ---
    # Rishi's real headshot goes to KIE as the reference image; the model keeps his face.
    "face_photo": "~/Desktop/Ai Resources - Most Important/Rishi's Pictures/Photos /RSJ07020.JPG",
    "model": "nano-banana-pro",
    "resolution": "2K",
    "sizes": ["1:1", "9:16"],  # post for feeds, story for stories/reels
    "art_label": "DIGITAL SCHOLAR · 4-MONTH AGENTIC AI DIGITAL MARKETING PROGRAM",
    "art_cta": "APPLY NOW →",
    "badge": ["RISHI JAIN", "100K+ LEARNERS TRAINED · ₹300CR+ ADS MANAGED"],
    "usps": ["BUILD YOUR OWN AI AGENTS", "REAL ADS ON LIVE ACCOUNTS", "CHENNAI CLASSROOM OR LIVE ON ZOOM",
             "7 CERTIFICATES", "PLACEMENT SUPPORT"],
    "tools": "ChatGPT (OpenAI logo), Claude (Anthropic's orange Claude starburst), Gemini (Google Gemini sparkle), "
             "Meta (Meta infinity logo), Google Ads, WordPress",
    # Each angle: one question hook, one scene with a stylish outfit for Rishi, one colour system.
    # Headlines F2_01-F2_06 ran live on 3 Dec 2026 (Rishi: "Yes, switch on").
    "angles": [
        {"key": "youtube", "label": "Free on YouTube?",
         "headline": "CAN'T I JUST LEARN THIS FREE ON YOUTUBE?", "highlight": "FREE ON YOUTUBE?",
         "sub": "YOUTUBE CAN'T HAND YOU A LIVE AD ACCOUNT.",
         "scene": "Bold red background with a subtle dark-red grid. On the left, a giant laptop shows a generic paused video player (a grey play button, a long progress bar, no text, no YouTube logo). On the right, the mentor in a black leather biker jacket over a white tee, half body, turned three-quarters, holding up a glowing live ads dashboard card with rising graph lines (no words on it) as if to say 'this is the difference'. Headline in white across the top; highlighted words on a yellow marker block. USP ticks in a white rounded panel bottom-left, logos in a row above the CTA, CTA button bright yellow with black text.",
         "primary": "YouTube shows you what a button does. It can't hand you a live ad account. In the {offer} you run real ads on live accounts and build your own AI agents, in a {format}. 7 certificates and placement support. Next batch starts {batch_day}.",
         "description": "{format}"},
        {"key": "nocoding", "label": "No background?",
         "headline": "NO MARKETING BACKGROUND. NO CODING. CAN I STILL DO IT?", "highlight": "CAN I STILL DO IT?",
         "sub": "YES. YOU BUILD EVERYTHING IN CLASS.",
         "scene": "Fresh mint-green background with black type. The mentor sits casually on the edge of a classroom desk on the right side, full body, in a grey hoodie under a camel overcoat and white sneakers, smiling and giving a relaxed thumbs-up. Behind him a big empty whiteboard with a hand-drawn tick mark (no words). Headline in heavy black type at the top-left; highlighted words on a hot-pink marker. Subhead in a black pill with white text. USP ticks stacked left, logos in a neat white strip, CTA button black with mint text.",
         "primary": "No marketing background and no coding? You can still do it. In the {offer} you build everything in class, step by step: your own AI agents and real ads on live accounts. {format}. Next batch starts {batch_day}.",
         "description": "No coding needed"},
        {"key": "aijob", "label": "Will AI take my job?",
         "headline": "WILL AI TAKE MY MARKETING JOB?", "highlight": "MY MARKETING JOB?",
         "sub": "AI REPLACES TASKS, NOT THE MARKETER WHO RUNS IT.",
         "scene": "Deep electric-violet background with cyan glow. A sleek chrome humanoid robot sits at a desk on the left typing on a laptop, while the mentor stands confidently behind it on the right, half body, in a charcoal turtleneck and black blazer, one hand resting on the robot's shoulder like a manager directing his assistant. Headline in white at the top; highlighted words in cyan. Subhead in white bold. USP ticks in a frosted-glass panel, logos in a glass strip, CTA button bright cyan with black text.",
         "primary": "AI replaces tasks, not the marketer who runs it. The {offer} teaches you to build and direct AI agents for research, content and ads, then use them on live accounts. {format}. Next batch starts {batch_day}.",
         "description": "Be the one who runs the AI"},
        {"key": "toolate", "label": "Too late at 28?",
         "headline": "I'M 28. IS IT TOO LATE TO SWITCH?", "highlight": "TOO LATE TO SWITCH?",
         "sub": "NO. PEOPLE SWITCH FROM EVERY BACKGROUND.",
         "scene": "Warm terracotta background with cream type. A giant vintage wall clock (plain face, no numbers, no words) fills the upper right; the mentor leans against it, full body, in an olive field jacket, white shirt and dark chinos, arms crossed, calm and smiling. Headline in cream at the top-left; highlighted words on a cream block with terracotta text. Subhead in bold cream. USP ticks in a cream card bottom-left, logos in a row, CTA button deep navy with white text.",
         "primary": "28 is not too late. People switch into marketing from every background. The {offer} takes you from zero to running real ads and your own AI agents in 4 months. {format}. Placement support included. Next batch starts {batch_day}.",
         "description": "Switch careers in 4 months"},
        {"key": "classroom", "label": "Real classroom",
         "headline": "LEARN IN A REAL CHENNAI CLASSROOM. NOT ANOTHER RECORDED COURSE.", "highlight": "REAL CHENNAI CLASSROOM.",
         "sub": "",
         "scene": "Cream background with deep forest-green type. The mentor teaches in a bright modern classroom: he stands at the right in a navy linen shirt with sleeves rolled, pointing at a big screen showing an ads dashboard (no words), while learners seen from behind sit at desks with laptops in the foreground, softly blurred, faces not visible. Headline in forest green at the top; highlighted words on a mustard-yellow block. No subhead. USP ticks in a forest-green panel with cream text, logos in a white strip, CTA button mustard yellow with green text.",
         "primary": "Not another recorded course. The {offer} is taught live in a real Chennai classroom (or live on Zoom): build your own AI agents, run real ads on live accounts, earn 7 certificates. Next batch starts {batch_day}.",
         "description": "Live classes, Chennai"},
        {"key": "reels", "label": "Stop saving reels",
         "headline": "STOP SAVING AI REELS. START BUILDING WITH AI.", "highlight": "START BUILDING WITH AI.",
         "sub": "",
         "scene": "Hot-pink background with black and white type. A giant smartphone stands on the left showing a grid of saved video thumbnails with bookmark icons (no words). The mentor steps out of the phone screen to the right, half body, in a white suit jacket over a black tee, holding a laptop open, mid-stride, energetic. Headline at the top: first sentence in black, highlighted words in white on a black block. No subhead. USP ticks in a white rounded panel, logos in a row, CTA button black with hot-pink text.",
         "primary": "Saving AI reels won't change your career. Building with AI will. In the {offer} you build your own AI agents and run real ads on live accounts. {format}. 7 certificates, placement support. Next batch starts {batch_day}.",
         "description": "Build, don't just watch"},
    ],
}


def load_brand(vault: pathlib.Path) -> dict:
    p = vault / "system" / "ad-studio" / "brand.json"
    b = read_json(p)
    if b and int(b.get("version") or 1) < BRAND_VERSION:
        # an older seed: keep it beside the new one, never silently mix the recipes
        write_json(p.with_name(f"brand.v{int(b.get('version') or 1)}.json"), b)
        b = None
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
    """One angle per ad (no repeats until the library runs out), each in every size."""
    rng = random.Random(seed)
    angles = list(brand["angles"])
    rng.shuffle(angles)
    ads = []
    for i in range(count):
        a = angles[i % len(angles)]
        ads.append({
            "n": i + 1,
            "angle": a["key"],
            "style": a["key"],
            "style_label": a.get("label") or a["key"],
            "headline": fill(a["headline"], brand),
            "sub": fill(a.get("sub", ""), brand),
            "primary_text": fill(a["primary"], brand),
            "description": fill(a.get("description", ""), brand),
            "cta": brand["cta"],
            "prompts": {ar: image_prompt(brand, a, ar, topic) for ar in brand.get("sizes") or ["1:1"]},
            "status": "queued",
            "image": None,
            "story": None,
            "error": "",
        })
    return ads


def image_prompt(brand: dict, angle: dict, aspect: str, topic: str = "") -> str:
    """The Format2 prompt (kie/format2_prompts.json): scene + exact copy blocks.
    Never hex codes in here: image models render them as literal text (CLAUDE.md)."""
    story = aspect == "9:16"
    shape = "tall vertical 9:16 story" if story else "square 1:1"
    head, hl = fill(angle["headline"], brand), fill(angle.get("highlight", ""), brand)
    sub = fill(angle.get("sub", ""), brand)
    lines = [
        f"Generate exactly ONE image with Nano Banana Pro, {shape}. Use this prompt exactly, do not ask me questions.",
        "Design a bold, high-converting Facebook/Instagram static ad. " + angle["scene"]
        + (" Keep all text and the button inside the safe middle area: leave the top 12 percent and the bottom 25 percent "
           "as background only, with no text and no button. Stack it vertically: headline at the top, the mentor and main "
           "visual in the middle, USPs and logos below, and the CTA button directly under them, its bottom edge no lower "
           "than 72 percent of the image height." if story else ""),
        "The man in the reference photo is the mentor: keep his face, beard and hairstyle exactly recognisable, photorealistic "
        "skin and lighting. Dress him exactly as described, in sharp, well-fitted, premium clothes. "
        "Do not put his face alone in the centre.",
    ]
    if topic:
        lines.append(f"The ad is about: {topic}.")
    lines += [
        "ALL text must be spelled exactly as written here, nothing else written.",
        f"TOP SMALL LABEL: '{brand['art_label']}'.",
        f"HEADLINE (biggest text, bold uppercase sans): '{head}'"
        + (f" with only '{hl}' highlighted (marker or colour block on those words only)." if hl else "."),
    ]
    if sub:
        lines.append(f"SUBHEAD (smaller, bold upright sans, under the headline): '{sub}'.")
    lines += [
        f"TOOLS: show the real, official logos of these six tools, each exactly once, each with its name under it: "
        f"{brand['tools']}. Use their actual brand logos, not made-up icons, and do not repeat any tool. "
        "The Claude logo is Anthropic's orange starburst (a radiating spark shape), never letters or initials in a tile.",
        "Props and screens carry no words at all: dashboards, cards and devices show only shapes and graph lines.",
        "USP ticks (each with a check mark): " + ", ".join(f"'{u}'" for u in brand["usps"]) + ".",
        f"SOCIAL PROOF badge next to the mentor: '{brand['badge'][0]}' and under it '{brand['badge'][1]}', clearly readable.",
        f"A big, high-contrast CTA button near the bottom: '{brand['art_cta']}'.",
        "Clean hierarchy, generous spacing, scroll-stopping, premium. No other words anywhere.",
    ]
    return "\n".join(lines)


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


KIE_UPLOAD = "https://kieai.redpandaai.co/api/file-base64-upload"


def face_ref_url(env: dict, brand: dict, vault: pathlib.Path) -> str | None:
    """Upload Rishi's headshot to KIE's temporary file store once and reuse the URL
    (KIE keeps uploads ~3 days; the cache trusts them for 2). Shrunk to 2048 px."""
    if mock():
        return "mock://face"
    photo = pathlib.Path(os.path.expanduser(brand.get("face_photo") or ""))
    if not photo.is_file():
        raise RuntimeError(f"face_photo not found: {photo}")
    cache = vault / "system" / "ad-studio" / ".face_ref.json"
    c = read_json(cache, {}) or {}
    if c.get("url") and c.get("path") == str(photo) and time.time() - float(c.get("t", 0)) < 2 * 86400:
        return c["url"]
    raw = photo.read_bytes()
    try:
        from io import BytesIO
        from PIL import Image, ImageOps
        im = ImageOps.exif_transpose(Image.open(BytesIO(raw))).convert("RGB")
        im.thumbnail((2048, 2048))
        buf = BytesIO()
        im.save(buf, "JPEG", quality=92)
        raw = buf.getvalue()
    except Exception:  # no Pillow: send the original
        pass
    j = http("POST", KIE_UPLOAD, headers={"Authorization": f"Bearer {kie_key(env)}"}, timeout=180, body={
        "base64Data": "data:image/jpeg;base64," + base64.b64encode(raw).decode(),
        "uploadPath": "argus-ad-studio", "fileName": "face-ref.jpg"})
    d = (j or {}).get("data") or {}
    url = d.get("downloadUrl") or d.get("fileUrl")
    if not url:
        raise RuntimeError(f"KIE face upload failed: {redact(str(j))[:200]}")
    write_json(cache, {"url": url, "t": time.time(), "path": str(photo)})
    return url


def kie_render(env: dict, prompt: str, dest: pathlib.Path, aspect: str = "1:1", refs: list | None = None,
               model: str = KIE_MODEL, resolution: str = "2K", timeout_s: int = 600) -> None:
    if mock():
        mock_image(prompt, dest, aspect)
        return
    key = kie_key(env)
    h = {"Authorization": f"Bearer {key}"}
    inp = {"prompt": prompt, "aspect_ratio": aspect, "resolution": resolution, "output_format": "png"}
    if refs:
        inp["image_input"] = list(refs)
    j = http("POST", f"{KIE}/api/v1/jobs/createTask", headers=h, body={"model": model, "input": inp})
    task = (j.get("data") or {}).get("taskId") if isinstance(j, dict) else None
    if not task:
        raise RuntimeError(f"KIE createTask failed: {str(j)[:200]}")
    t0 = time.time()
    wait = 4.0
    while time.time() - t0 < timeout_s:
        time.sleep(wait)
        wait = min(wait * 1.3, 10.0)
        r = http("GET", f"{KIE}/api/v1/jobs/recordInfo?taskId={urllib.parse.quote(task)}", headers=h)
        d = (r or {}).get("data") or {}
        state = str(d.get("state", "")).lower()
        if state == "success":
            res = d.get("resultJson")
            res = json.loads(res) if isinstance(res, str) else (res or {})
            urls = res.get("resultUrls") or []
            if not urls:
                raise RuntimeError("KIE finished without an image URL")
            raw = http("GET", urls[0], timeout=180)
            if not isinstance(raw, bytes):
                raise RuntimeError("KIE image download was not binary")
            dest.write_bytes(raw)
            return
        if state in ("fail", "failed", "error"):
            raise RuntimeError(f"KIE render failed: {d.get('failMsg') or d.get('failCode') or 'unknown'}")
    raise RuntimeError(f"KIE render timed out after {timeout_s}s")


def mock_image(prompt: str, dest: pathlib.Path, aspect: str = "1:1") -> None:
    head = re.search(r"HEADLINE[^:]*: '([^']+)'", prompt)
    text = head.group(1) if head else "Ad"
    w, h = (864, 1536) if aspect == "9:16" else (1024, 1024)
    try:
        from PIL import Image, ImageDraw
        img = Image.new("RGB", (w, h), (250, 244, 233))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, w, 18], fill=(255, 107, 87))
        y = h // 3
        for line in re.findall(r".{1,22}(?:\s|$)", text):
            d.text((60, y), line.strip(), fill=(24, 30, 58))
            y += 40
        d.text((60, h - 80), f"MOCK RENDER {aspect}", fill=(150, 140, 160))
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
        "topic": topic, "model": (str(brand.get("model") or KIE_MODEL) + " · face ref") if not mock() else "mock", "mock": mock(),
        "brand_review": bool(brand.get("review")), "offer": brand["offer"], "ads": ads, "meta": None, "error": "",
        "auto_push": bool(brand.get("auto_push_to_meta", True)),
    })
    try:
        man["credits_before"] = kie_credits(env)
    except Exception as e:  # credits are nice-to-have; a bad key shows up on render
        man["credits_before"] = None
        man["phase"] = f"Credit check failed: {e}"
    write_json(mpath, man)

    model = str(brand.get("model") or KIE_MODEL)
    resolution = str(brand.get("resolution") or "2K")
    try:
        refs = [face_ref_url(env, brand, vault)]
    except Exception as e:
        refs = None
        man["phase"] = f"Face reference failed, rendering without it: {redact(str(e))[:160]}"
        write_json(mpath, man)

    lane = None
    if brand.get("auto_push_to_meta", True):
        lane = MetaLane(vault, batch, man, mpath, env, brand)
        threading.Thread(target=lane.prepare, daemon=True).start()

    def one(ad):
        ad["status"] = "rendering"
        ad["started_at"] = now_iso()
        write_json(mpath, man)
        errors = []
        for aspect, prompt in ad["prompts"].items():
            name = f"ad-{ad['n']}{'-story' if aspect == '9:16' else ''}.png"
            try:
                kie_render(env, prompt, bdir / name, aspect, refs, model, resolution)
                ad["story" if aspect == "9:16" else "image"] = name
            except Exception as e:
                errors.append(f"{aspect}: {redact(str(e))[:200]}")
            write_json(mpath, man)
        # the post (1:1) is what Meta gets; a missing story is a warning, not a failure
        ad["status"] = "ready" if ad["image"] else "failed"
        ad["error"] = "; ".join(errors)[:300]
        ad["finished_at"] = now_iso()
        man["updated_at"] = now_iso()
        write_json(mpath, man)
        if lane and ad["status"] == "ready":
            lane.push(ad)  # straight into the ARGUS Creatives ad set, PAUSED

    man["phase"] = f"Rendering {len(ads)} ads with {man['model']}"
    write_json(mpath, man)
    with cf.ThreadPoolExecutor(max_workers=min(6, len(ads))) as pool:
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


def meta_env(env: dict, brand: dict | None = None) -> tuple:
    token = env.get("META_ADS_SYSTEM_USER_TOKEN") or env.get("META_ACCESS_TOKEN") or ""
    acct = (env.get("AD_STUDIO_AD_ACCOUNT_ID") or (brand or {}).get("meta_account")
            or env.get("META_AD_ACCOUNT_ID") or DEFAULT_ACCOUNT)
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


LEAD_GOALS = ("LEAD_GENERATION", "QUALITY_LEAD")


def rank_adsets(sets: list, names: list) -> list:
    """Best reference first: on-form lead gen, then the earliest matching name
    fragment, then active, then newest (Meta ids grow with creation time).
    Ad sets matching no fragment are dropped."""
    def name_rank(s):
        n = (s.get("name", "") + " " + ((s.get("campaign") or {}).get("name") or "")).lower()
        for i, frag in enumerate(names):
            if frag.lower() in n:
                return i
        return None
    keep = [s for s in sets if name_rank(s) is not None]
    return sorted(keep, key=lambda s: (
        not (s.get("destination_type") == "ON_AD" and s.get("optimization_goal") in LEAD_GOALS),
        name_rank(s),
        s.get("effective_status") != "ACTIVE",
        -int(s.get("id") or 0),
    ))


def find_reference(g: Graph, acct: str, env: dict, names: list | None = None) -> dict:
    """Copy page, IG account, lead form, targeting and the placement setup from a real
    4-Month lead ad set. Reads both creative shapes: plain link_data and the
    asset_feed_spec (square feed + 9:16 story) shape the DS4M loop uses."""
    if mock():
        return {"adset_id": "mock_adset", "adset_name": "DS4M mock reference", "campaign_id": "mock_campaign",
                "campaign_name": "DS4M mock campaign", "campaign_abo": True, "campaign_objective": "OUTCOME_LEADS",
                "optimization_goal": "LEAD_GENERATION", "billing_event": "IMPRESSIONS", "destination_type": "ON_AD",
                "promoted_object": {"page_id": "mock_page"}, "targeting": {"geo_locations": {"countries": ["IN"]}},
                "page_id": "mock_page", "instagram_user_id": None, "lead_gen_form_id": "mock_form",
                "cta_type": "APPLY_NOW", "link": "http://fb.me/", "budget_paise": 100000,
                "feed_spec": None, "dof": None}
    fields = ("id,name,effective_status,optimization_goal,billing_event,bid_strategy,destination_type,promoted_object,"
              "targeting,daily_budget,campaign{id,name,objective,daily_budget,lifetime_budget}")
    ref_id = env.get("AD_STUDIO_REFERENCE_ADSET_ID")
    if ref_id:
        sets = [g.get(ref_id, fields=fields)]
    else:
        sets = (g.get(f"{acct}/adsets", fields=fields, limit=200,
                      filtering=[{"field": "effective_status", "operator": "IN",
                                  "value": ["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]}]) or {}).get("data", [])
        sets = rank_adsets(sets, names or ["DS4M"])[:15]
    for s in sets:
        po = s.get("promoted_object") or {}
        if not po.get("page_id"):
            continue
        ads = (g.get(f"{s['id']}/ads", fields="creative{object_story_spec,asset_feed_spec,degrees_of_freedom_spec,"
                                              "instagram_user_id,actor_id}", limit=10) or {}).get("data", [])
        for ad in ads:
            cr = ad.get("creative") or {}
            oss = cr.get("object_story_spec") or {}
            afs = cr.get("asset_feed_spec") or {}
            ld = oss.get("link_data") or (oss.get("video_data") or {})
            cta = ld.get("call_to_action") or {}
            if not cta and afs.get("call_to_actions"):
                cta = afs["call_to_actions"][0]
            form = (cta.get("value") or {}).get("lead_gen_form_id")
            if s.get("destination_type") == "ON_AD" and not form:
                continue
            camp = s.get("campaign") or {}
            abo = not (camp.get("daily_budget") or camp.get("lifetime_budget"))
            budget = int(s.get("daily_budget") or camp.get("daily_budget") or 100000)
            link = ld.get("link") or ((afs.get("link_urls") or [{}])[0].get("website_url")) or "http://fb.me/"
            return {
                "adset_id": s["id"], "adset_name": s.get("name"),
                "campaign_id": camp.get("id"), "campaign_name": camp.get("name"), "campaign_abo": abo,
                "campaign_objective": camp.get("objective") or "OUTCOME_LEADS",
                "optimization_goal": s.get("optimization_goal"), "billing_event": s.get("billing_event") or "IMPRESSIONS",
                "bid_strategy": s.get("bid_strategy"),
                "destination_type": s.get("destination_type"), "promoted_object": po, "targeting": s.get("targeting") or {},
                "page_id": oss.get("page_id") or po["page_id"],
                "instagram_user_id": oss.get("instagram_user_id") or cr.get("instagram_user_id"),
                "lead_gen_form_id": form, "cta_type": cta.get("type") or "APPLY_NOW",
                "link": link, "budget_paise": min(budget, 150000),
                "feed_spec": afs if afs.get("asset_customization_rules") else None,
                "dof": cr.get("degrees_of_freedom_spec"),
            }
    raise RuntimeError(f"No lead ad set with a page and lead form matching {names or ['DS4M']} in {acct}. "
                       "Set AD_STUDIO_REFERENCE_ADSET_ID or brand.json reference_names.")


def placement_feed_spec(ref: dict, a: dict, sq_hash: str, vt_hash: str, tag: str) -> dict:
    """The reference's square-feed / 9:16-story asset_feed_spec with this ad's images and copy."""
    src = ref["feed_spec"]
    sq, vt = f"{tag}_sq", f"{tag}_vt"
    rules = []
    for r in src.get("asset_customization_rules") or []:
        spec = r.get("customization_spec") or {}
        story = any("story" in x or "reels" in x for k, v in spec.items() if k.endswith("_positions") for x in v)
        rules.append({"customization_spec": spec, "image_label": {"name": vt if story else sq},
                      "priority": r.get("priority")})
    cta = {"type": ref["cta_type"]}
    if ref.get("lead_gen_form_id"):
        cta["value"] = {"lead_gen_form_id": ref["lead_gen_form_id"]}
    return {
        "images": [{"hash": sq_hash, "adlabels": [{"name": sq}]}, {"hash": vt_hash, "adlabels": [{"name": vt}]}],
        "bodies": [{"text": a["primary_text"]}],
        "titles": [{"text": a.get("description") or a["headline"][:40]}],
        "descriptions": src.get("descriptions") or [{"text": "4-Month Agentic AI Digital Marketing Program"}],
        "link_urls": src.get("link_urls") or [{"website_url": ref["link"]}],
        "call_to_action_types": [ref["cta_type"]],
        "call_to_actions": [cta],
        "ad_formats": ["SINGLE_IMAGE"],
        "asset_customization_rules": rules,
        "optimization_type": "PLACEMENT",
    }


# --- the Meta lane ---------------------------------------------------------------
# Rishi (4 Dec 2026): one standing campaign, "ARGUS Creatives", in the DS offline
# account, set up like DS4M_FlowStatics_LeadGen_Chennai. Each batch gets its own ad
# set, COPIED from the live Chennai reference ad set (targeting, lead form, exclusions,
# ₹1,000/day) while the images render, and every ad goes in the moment its images
# land, so the demo shows creative -> Meta in seconds. Everything stays PAUSED.

CAMPAIGN_CACHE = "meta-campaign.json"


def ensure_campaign(g: "Graph", acct: str, ref: dict, name: str, vault: pathlib.Path) -> str:
    """The standing ARGUS campaign: cached id if it still exists, else found by name, else
    created PAUSED with the reference's objective and ad-set budgets (ABO)."""
    if mock():
        return "mock_argus_campaign"
    cache = vault / "system" / "ad-studio" / CAMPAIGN_CACHE
    c = read_json(cache, {}) or {}
    if c.get("account") == acct and c.get("name") == name and c.get("id"):
        try:
            got = g.get(c["id"], fields="id,effective_status")
            if got.get("id") and got.get("effective_status") not in ("DELETED", "ARCHIVED"):
                return c["id"]
        except Exception:
            pass
    found = (g.get(f"{acct}/campaigns", fields="id,name,effective_status", limit=50,
                   filtering=[{"field": "name", "operator": "EQUAL", "value": name}]) or {}).get("data", [])
    found = [x for x in found if x.get("effective_status") not in ("DELETED", "ARCHIVED")]
    if found:
        cid = found[0]["id"]
    else:
        cid = g.post(f"{acct}/campaigns", name=name, objective=ref.get("campaign_objective") or "OUTCOME_LEADS",
                     status="PAUSED", special_ad_categories=[], buying_type="AUCTION",
                     is_adset_budget_sharing_enabled=False)["id"]
    write_json(cache, {"account": acct, "name": name, "id": cid, "t": now_iso()})
    return cid


def push_ad(g: "Graph", acct: str, ref: dict, adset_id: str, a: dict, bdir: pathlib.Path, tag: str) -> dict:
    """Upload this ad's post (+ story) and create its creative and PAUSED ad."""
    def upload(path: pathlib.Path, name: str) -> str:
        up = g.post(f"{acct}/adimages", bytes=base64.b64encode(path.read_bytes()).decode(), name=name, _names=[name])
        return next(iter(up["images"].values()))["hash"]

    sq_hash = upload(bdir / a["image"], f"{tag}_sq.png")
    oss = {"page_id": ref["page_id"]}
    if ref.get("instagram_user_id"):
        oss["instagram_user_id"] = ref["instagram_user_id"]
    creative = {"name": f"{tag}_C"}
    if a.get("story") and ref.get("feed_spec"):
        vt_hash = upload(bdir / a["story"], f"{tag}_vt.png")
        creative.update(object_story_spec=oss, asset_feed_spec=placement_feed_spec(ref, a, sq_hash, vt_hash, tag))
    else:
        cta = {"type": ref["cta_type"]}
        if ref.get("lead_gen_form_id"):
            cta["value"] = {"lead_gen_form_id": ref["lead_gen_form_id"]}
        oss["link_data"] = {"image_hash": sq_hash, "message": a["primary_text"], "name": a["headline"],
                            "description": a.get("description") or "", "link": ref["link"], "call_to_action": cta}
        creative["object_story_spec"] = oss
    if ref.get("dof"):
        creative["degrees_of_freedom_spec"] = ref["dof"]  # same AI-enhancement opt-outs as the reference
    cr = g.post(f"{acct}/adcreatives", **creative)
    ad = g.post(f"{acct}/ads", name=f"{tag}_{a['angle']}", adset_id=adset_id,
                creative={"creative_id": cr["id"]}, status="PAUSED")
    return {"ad_id": ad["id"], "creative_id": cr["id"]}


class MetaLane:
    """Prepares the batch's ad set in the ARGUS campaign and pushes ads into it."""

    def __init__(self, vault: pathlib.Path, batch: str, man: dict, mpath: pathlib.Path, env: dict, brand: dict):
        self.vault, self.batch, self.man, self.mpath, self.env, self.brand = vault, batch, man, mpath, env, brand
        self.bdir = mpath.parent
        self.ready = threading.Event()
        self.ok = False
        self.g = self.ref = self.acct = None
        self.lock = threading.Lock()
        self.stamp = dt.datetime.now().strftime("%d%b_%H%M")
        meta = man.get("meta") or {}
        if meta.get("status") in ("ready", "done") and meta.get("adset_id") and not meta.get("plan_only"):
            self.meta = meta  # a batch that was prepared before (manual push of what's left)
        else:
            self.meta = {"status": "preparing", "phase": "Getting the ARGUS Creatives campaign ready", "plan_only": False,
                         "mock": mock(), "campaign_id": None, "adset_id": None, "ads": [], "error": "", "url": None,
                         "started_at": now_iso()}
        man["meta"] = self.meta

    def _save(self):
        self.man["updated_at"] = now_iso()
        write_json(self.mpath, self.man)

    def _connect(self):
        token, self.acct = meta_env(self.env, self.brand)
        if not token and not mock():
            raise RuntimeError("META_ADS_SYSTEM_USER_TOKEN not found (Ads project .env or ~/.claude/.env)")
        self.g = Graph(token)
        self.ref = find_reference(self.g, self.acct, self.env, self.brand.get("reference_names"))
        self.meta["account"] = self.acct
        self.meta["reference"] = {k: self.ref.get(k) for k in ("adset_id", "adset_name", "campaign_name", "page_id",
                                                               "lead_gen_form_id", "optimization_goal", "destination_type")}

    def plan(self) -> None:
        self._connect()
        name = self.brand.get("argus_campaign") or "ARGUS Creatives"
        n = len([a for a in self.man.get("ads", []) if a.get("status") == "ready" and not (a.get("meta") or {}).get("ad_id")])
        self.meta.update(plan_only=True, status="planned",
                         phase=f"Would add {n} PAUSED ads in a new ad set (copy of {self.ref.get('adset_name')}) "
                               f"inside {name}")
        self._save()

    def prepare(self) -> None:
        try:
            self._connect()
            if self.meta.get("adset_id"):
                self.ok = True
                return
            name = self.brand.get("argus_campaign") or "ARGUS Creatives"
            cid = ensure_campaign(self.g, self.acct, self.ref, name, self.vault)
            self.meta.update(campaign_id=cid, phase="Copying your Chennai ad set into ARGUS Creatives")
            self._save()
            label = f"ARGUS_{self.stamp}_{self.batch[-6:]}"
            try:
                r = self.g.post(f"{self.ref['adset_id']}/copies", campaign_id=cid, deep_copy=False,
                                status_option="PAUSED")
                adset_id = r.get("copied_adset_id") or r.get("id")
                if not adset_id:
                    raise RuntimeError(f"copy returned no id: {str(r)[:120]}")
                self.g.post(adset_id, name=label)
            except Exception as e:  # copy refused: build the same ad set from its fields
                if mock():
                    raise
                fields = {"name": label, "campaign_id": cid, "status": "PAUSED",
                          "daily_budget": int(self.brand.get("adset_daily_budget_paise") or self.ref["budget_paise"]),
                          "optimization_goal": self.ref["optimization_goal"], "billing_event": self.ref["billing_event"],
                          "bid_strategy": self.ref.get("bid_strategy") or "LOWEST_COST_WITHOUT_CAP",
                          "promoted_object": self.ref["promoted_object"], "targeting": self.ref["targeting"]}
                if self.ref.get("destination_type"):
                    fields["destination_type"] = self.ref["destination_type"]
                adset_id = self.g.post(f"{self.acct}/adsets", **fields)["id"]
                self.meta["copy_fallback"] = redact(str(e))[:160]
            num = self.acct.replace("act_", "")
            self.meta.update(adset_id=adset_id, names={"campaign": name, "adset": label}, status="ready",
                             phase=f"Ready in {name}: ads go in as they render",
                             url=f"https://adsmanager.facebook.com/adsmanager/manage/ads?act={num}"
                                 f"&selected_campaign_ids={cid}&selected_adset_ids={adset_id}")
            self.ok = True
        except Exception as e:
            self.meta.update(status="failed", error=redact(str(e))[:400], phase="Meta setup failed")
        finally:
            self._save()
            self.ready.set()

    def push(self, a: dict) -> None:
        """Called per ad as soon as its images exist. Never raises."""
        self.ready.wait(timeout=300)
        if not self.ok or (a.get("meta") or {}).get("ad_id"):
            return
        a["meta"] = {"status": "pushing"}
        self._save()
        try:
            ids = push_ad(self.g, self.acct, self.ref, self.meta["adset_id"], a, self.bdir,
                          f"ARGUS_{self.stamp}_{a['n']}")
            a["meta"] = {"status": "in_meta", **ids}
            with self.lock:
                self.meta["ads"].append({"n": a["n"], **ids})
                done = len(self.meta["ads"])
            self.meta["phase"] = f"{done} ad{'s' if done != 1 else ''} in {self.meta['names']['campaign']}, PAUSED"
            self.meta["status"] = "done"
        except Exception as e:
            a["meta"] = {"status": "failed", "error": redact(str(e))[:300]}
        self._save()


def task_publish(vault: pathlib.Path, batch: str, plan_only: bool) -> int:
    """Manual push (or plan) for whatever the auto lane did not put in Meta."""
    env = env_chain()
    bdir = batch_dir(vault, batch)
    mpath = bdir / "manifest.json"
    man = read_json(mpath)
    if not man:
        raise SystemExit("no such batch")
    brand = load_brand(vault)
    lane = MetaLane(vault, batch, man, mpath, env, brand)
    try:
        todo = [a for a in man.get("ads", []) if a.get("status") == "ready" and a.get("image")
                and not (a.get("meta") or {}).get("ad_id")]
        if not todo and not plan_only:
            raise RuntimeError("Nothing left to publish: every ready ad is already in Meta")
        if plan_only:
            lane.plan()
            return 0
        lane.prepare()
        if not lane.ok:
            return 1
        for a in todo:
            lane.push(a)
        failed = [a for a in todo if (a.get("meta") or {}).get("status") != "in_meta"]
        if failed:
            lane.meta.update(status="failed", error=failed[0]["meta"].get("error", "push failed"))
        lane.meta["finished_at"] = now_iso()
        lane._save()
        return 1 if failed else 0
    except Exception as e:
        lane.meta.update(status="failed", error=redact(str(e))[:400], phase="Meta push failed", finished_at=now_iso())
        lane._save()
        return 1


def task_prepare_campaign(vault: pathlib.Path) -> int:
    """Create (or find) the standing ARGUS Creatives campaign now, so demos start warm."""
    env = env_chain()
    brand = load_brand(vault)
    token, acct = meta_env(env, brand)
    g = Graph(token)
    ref = find_reference(g, acct, env, brand.get("reference_names"))
    cid = ensure_campaign(g, acct, ref, brand.get("argus_campaign") or "ARGUS Creatives", vault)
    print(json.dumps({"account": acct, "campaign_id": cid, "name": brand.get("argus_campaign") or "ARGUS Creatives",
                      "reference_adset": ref.get("adset_name")}))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="ARGUS Ad Studio")
    ap.add_argument("--task", choices=["generate", "publish", "prepare-campaign"])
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
    vault = pathlib.Path(a.vault).expanduser().resolve()
    if a.task == "prepare-campaign":
        return task_prepare_campaign(vault)
    if not a.task or not a.batch:
        ap.error("--task and --batch are required")
    if a.task == "generate":
        count = a.count or int(load_brand(vault).get("default_count") or 4)
        return task_generate(vault, a.batch, count, a.topic[:200])
    return task_publish(vault, a.batch, a.plan)


if __name__ == "__main__":
    sys.exit(main())
