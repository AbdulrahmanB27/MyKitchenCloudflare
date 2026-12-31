#!/usr/bin/env python3
"""
Reads a public Instagram, TikTok or YouTube post on a computer (not on Cloudflare):
1. The caption, the author and the subtitles, with yt-dlp, curl_cffi and each site's embed pages
2. The video itself, made smaller with FFmpeg so that the AI can watch it
Only public addresses are fetched, and temporary files are always removed.
"""

import argparse
import base64
import html
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.parse
from typing import Any, Dict, List, Optional

# Ensure persistent workspace .pylibs is on sys.path
ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
PYLIBS_DIR = os.path.join(ROOT_DIR, ".pylibs")
if os.path.isdir(PYLIBS_DIR) and PYLIBS_DIR not in sys.path:
    sys.path.insert(0, PYLIBS_DIR)

# Prioritize IPv4 (AF_INET) over IPv6 (AF_INET6) for Python stdlib sockets
_orig_getaddrinfo = socket.getaddrinfo


def _ipv4_first_getaddrinfo(host: Any, port: Any, family: int = 0, type: int = 0, proto: int = 0, flags: int = 0) -> Any:
    res = _orig_getaddrinfo(host, port, family, type, proto, flags)
    return sorted(res, key=lambda item: 0 if item[0] == socket.AF_INET else 1)


socket.getaddrinfo = _ipv4_first_getaddrinfo  # type: ignore

try:
    from curl_cffi import requests as cffi_requests, CurlOpt  # type: ignore
    HAS_CFFI = True
    # Force libcurl inside curl_cffi to use IPv4 (CURL_IPRESOLVE_V4 = 1) so it never hangs on IPv6 blackholes
    CFFI_CURL_OPTS = {CurlOpt.IPRESOLVE: 1}
except ImportError:
    import urllib.request
    HAS_CFFI = False
    CFFI_CURL_OPTS = {}

def is_safe_public_url(url: str) -> bool:
    """
    SSRF guard adapted from pick-a-recipe's url_safety.py.
    Rejects non-HTTP(S) schemes and private/loopback/link-local/reserved IPs.
    """
    if not url or not isinstance(url, str):
        return False
    try:
        parsed = urllib.parse.urlparse(url.strip())
        if parsed.scheme not in ("http", "https"):
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        lower_host = hostname.lower()
        if lower_host in ("localhost", "0.0.0.0", "::1") or lower_host.endswith(".local") or lower_host.endswith(".internal"):
            return False

        addr_info = socket.getaddrinfo(hostname, None)
        for family, _, _, _, sockaddr in addr_info:
            ip_str = sockaddr[0]
            ip_obj = ipaddress.ip_address(ip_str)
            if (
                ip_obj.is_private
                or ip_obj.is_loopback
                or ip_obj.is_link_local
                or ip_obj.is_multicast
                or ip_obj.is_reserved
                or ip_obj.is_unspecified
            ):
                return False
        return True
    except Exception:
        return False


def http_get(url: str, headers: Optional[Dict[str, str]] = None, timeout: int = 8, impersonate: str = "chrome") -> Optional[str]:
    if not is_safe_public_url(url):
        return None
    try:
        if HAS_CFFI:
            res = cffi_requests.get(
                url,
                headers=headers or {},
                impersonate=impersonate,
                curl_options=CFFI_CURL_OPTS,
                timeout=timeout,
                allow_redirects=True,
            )
            if res.status_code < 400:
                return res.text
        else:
            req_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
            if headers:
                req_headers.update(headers)
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", "ignore")
    except Exception:
        pass
    return None


def http_get_bytes(url: str, headers: Optional[Dict[str, str]] = None, timeout: int = 10, max_bytes: int = 22 * 1024 * 1024) -> Optional[bytes]:
    if not is_safe_public_url(url):
        return None
    try:
        if HAS_CFFI:
            res = cffi_requests.get(
                url,
                headers=headers or {},
                impersonate="chrome",
                curl_options=CFFI_CURL_OPTS,
                timeout=timeout,
                allow_redirects=True,
            )
            if res.status_code < 400 and len(res.content) <= max_bytes:
                return res.content
        else:
            req_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
            if headers:
                req_headers.update(headers)
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read(max_bytes + 1)
                if len(data) <= max_bytes:
                    return data
    except Exception:
        pass
    return None


def has_substantive_recipe_text(text: str) -> bool:
    """Checks if caption already contains structured ingredients and measurements."""
    if not text or len(text.strip()) < 90:
        return False
    lower = text.lower()
    unit_matches = re.findall(
        r"\b(?:\d+\s*(?:g|kg|ml|l|oz|lb|lbs|tbsp|tsp|cup|cups|clove|cloves|gram|grams|teaspoon|tablespoon|cucharada|taza|gramos|el|tl|prise|cuill[eè]re|tasse)|\d+/\d+|½|¼|¾)\b",
        lower,
    )
    keyword_matches = sum(
        1 for kw in [
            "ingredient", "instruction", "direction", "method", "step",
            "recipe", "bake", "simmer", "preheat", "whisk", "chop", "mince",
            "ingrédients", "zutaten", "ingredientes", "ingredienti", "zubereitung", "preparación"
        ]
        if kw in lower
    )
    return len(unit_matches) >= 2 or (len(unit_matches) >= 1 and keyword_matches >= 2)


def extract_keyframes_ffmpeg(video_path: str, max_frames: int = 4) -> List[str]:
    """
    Adapted from pick-a-recipe's frame_selector.py.
    Extracts evenly spaced visual frames as base64 JPEGs using FFmpeg.
    """
    frames_b64: List[str] = []
    temp_dir = tempfile.mkdtemp(prefix="mykitchen-frames-")
    try:
        out_pattern = os.path.join(temp_dir, "frame_%02d.jpg")
        cmd = [
            "ffmpeg", "-y", "-i", video_path,
            "-vf", "fps=1/3,scale='min(720,iw)':-2",
            "-frames:v", str(max_frames),
            "-q:v", "4",
            out_pattern
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        for fname in sorted(os.listdir(temp_dir)):
            if fname.endswith(".jpg"):
                fpath = os.path.join(temp_dir, fname)
                with open(fpath, "rb") as f:
                    frames_b64.append(base64.b64encode(f.read()).decode("ascii"))
    except Exception:
        pass
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
    return frames_b64


def compress_video_bytes_for_gemini(raw_bytes: bytes) -> Dict[str, Any]:
    """
    Compresses raw MP4 video bytes into a compact 480p H.264 + AAC MP4 (<4MB)
    so Gemini 3.8 Flash can inspect all frames and transcribe audio in ~4 seconds.
    """
    out: Dict[str, Any] = {}
    if not raw_bytes:
        return out
    if len(raw_bytes) <= 3.2 * 1024 * 1024:
        out["videoBase64"] = base64.b64encode(raw_bytes).decode("ascii")
        out["mimeType"] = "video/mp4"
        return out

    temp_dir = tempfile.mkdtemp(prefix="mykitchen-vcomp-")
    try:
        in_p = os.path.join(temp_dir, "in.mp4")
        out_p = os.path.join(temp_dir, "compact.mp4")
        with open(in_p, "wb") as f:
            f.write(raw_bytes)
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", in_p,
                "-t", "240",
                "-vf", "scale=-2:480",
                "-r", "12",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "31",
                "-c:a", "aac", "-b:a", "48k",
                out_p,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=12,
        )
        if os.path.exists(out_p) and 0 < os.path.getsize(out_p) <= 12 * 1024 * 1024:
            with open(out_p, "rb") as vf:
                out["videoBase64"] = base64.b64encode(vf.read()).decode("ascii")
            out["mimeType"] = "video/mp4"
        elif len(raw_bytes) <= 14 * 1024 * 1024:
            out["videoBase64"] = base64.b64encode(raw_bytes).decode("ascii")
            out["mimeType"] = "video/mp4"
        else:
            out["keyframesBase64"] = extract_keyframes_ffmpeg(in_p, max_frames=4)
    except Exception:
        if len(raw_bytes) <= 14 * 1024 * 1024:
            out["videoBase64"] = base64.b64encode(raw_bytes).decode("ascii")
            out["mimeType"] = "video/mp4"
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
    return out


def resolve_tiktok_tikwm(url: str, download_media: bool = True) -> Dict[str, Any]:
    """
    Resolves TikTok video metadata, full caption, author, cover image, and direct MP4 video stream
    using TikWM API over IPv4 Chrome TLS impersonation (bypasses TikTok datacenter IP blocks).
    """
    res: Dict[str, Any] = {}
    api_url = f"https://www.tikwm.com/api/?url={urllib.parse.quote(url)}"
    raw = http_get(api_url, timeout=6, impersonate="chrome")
    if not raw:
        return res
    try:
        parsed = json.loads(raw)
        data = parsed.get("data") or {}
        if not isinstance(data, dict) or not data:
            return res

        caption = (data.get("title") or "").strip()
        author_obj = data.get("author") or {}
        creator = author_obj.get("unique_id") or author_obj.get("nickname")
        thumb = data.get("origin_cover") or data.get("cover")
        play_url = data.get("play") or data.get("wmplay")

        if caption:
            res["caption"] = caption
            res["description"] = caption
            res["title"] = caption[:80]
        if creator:
            res["creator"] = creator
        if thumb:
            res["thumbnailUrl"] = thumb
        if play_url:
            res["directVideoUrl"] = play_url

        if download_media and play_url and not has_substantive_recipe_text(caption):
            vbytes = http_get_bytes(play_url, timeout=10, max_bytes=22 * 1024 * 1024)
            if vbytes:
                res.update(compress_video_bytes_for_gemini(vbytes))
    except Exception:
        pass
    return res


def resolve_instagram_embed(shortcode: str) -> Dict[str, Any]:
    """
    Extracts Instagram caption, author, high-res cover image, carousel images,
    comments, and direct video_url (when available) from Instagram's embed contextJSON + OpenGraph.
    """
    result: Dict[str, Any] = {}
    embed_url = f"https://www.instagram.com/p/{shortcode}/embed/captioned/"
    embed_html = http_get(embed_url, timeout=8, impersonate="chrome")

    if embed_html:
        ctx_m = re.search(r"\"contextJSON\"\s*:\s*(\"(?:\\.|[^\"\\])*\")", embed_html)
        if ctx_m:
            try:
                raw_json_str = json.loads(ctx_m.group(1))
                ctx_data = json.loads(raw_json_str)
                media = (
                    ctx_data.get("gql_data", {}).get("shortcode_media")
                    or ctx_data.get("shortcode_media")
                    or {}
                )
                if isinstance(media, dict) and media:
                    owner = media.get("owner") or {}
                    creator = owner.get("username") or owner.get("full_name")
                    if creator:
                        result["creator"] = creator

                    cap_edges = (media.get("edge_media_to_caption") or {}).get("edges") or []
                    if cap_edges and isinstance(cap_edges[0], dict):
                        cap_text = (cap_edges[0].get("node") or {}).get("text")
                        if cap_text:
                            result["caption"] = cap_text.strip()

                    comm_edges = (media.get("edge_media_to_comment") or {}).get("edges") or []
                    owner_comments: List[str] = []
                    for ce in comm_edges:
                        node = (ce or {}).get("node") or {}
                        c_user = (node.get("owner") or {}).get("username")
                        c_text = node.get("text") or ""
                        if c_text and (c_user == owner.get("username") or len(c_text) > 120):
                            owner_comments.append(c_text.strip())
                    if owner_comments:
                        combined = (result.get("caption") or "") + "\n\n[Creator Comment]:\n" + "\n".join(owner_comments)
                        result["caption"] = combined.strip()

                    display_url = media.get("display_url") or media.get("thumbnail_src")
                    if display_url:
                        result["thumbnailUrl"] = display_url

                    if media.get("video_url"):
                        result["directVideoUrl"] = media["video_url"]

                    sidecar_edges = (media.get("edge_sidecar_to_children") or {}).get("edges") or []
                    extra_images: List[str] = []
                    for se in sidecar_edges:
                        snode = (se or {}).get("node") or {}
                        if snode.get("video_url") and not result.get("directVideoUrl"):
                            result["directVideoUrl"] = snode["video_url"]
                        if snode.get("display_url"):
                            extra_images.append(snode["display_url"])
                    if extra_images:
                        result["carouselImages"] = extra_images[:4]
            except Exception:
                pass

        if not result.get("creator"):
            user_m = (
                re.search(r"<a[^>]+class=\"[^\"]*CaptionUsername[^\"]*\"[^>]*>([^<]+)</a>", embed_html, re.I)
                or re.search(r"<span[^>]+class=\"[^\"]*UsernameText[^\"]*\"[^>]*>([^<]+)</span>", embed_html, re.I)
                or re.search(r"<a[^>]+class=\"[^\"]*UsernameText[^\"]*\"[^>]*>([^<]+)</a>", embed_html, re.I)
            )
            if user_m:
                result["creator"] = html.unescape(user_m.group(1)).strip()

        if not result.get("caption"):
            cap_div = re.search(r"<div class=\"Caption\"[^>]*>([\s\S]*?)</div>", embed_html, re.I)
            if cap_div:
                raw_c = cap_div.group(1)
                raw_c = re.sub(r"<div class=\"CaptionComments\"[\s\S]*$", "", raw_c, flags=re.I)
                raw_c = re.sub(r"<a class=\"CaptionUsername\"[^>]*>[^<]*</a>", "", raw_c, flags=re.I)
                raw_c = re.sub(r"<br\s*/?>", "\n", raw_c, flags=re.I)
                clean_c = html.unescape(re.sub(r"<[^>]+>", " ", raw_c)).strip()
                if clean_c:
                    result["caption"] = clean_c

    if not result.get("caption") or not result.get("thumbnailUrl") or not result.get("creator"):
        og_html = http_get(
            f"https://www.instagram.com/p/{shortcode}/",
            headers={"User-Agent": "facebookexternalhit/1.1"},
            timeout=6,
        )
        if og_html:
            og_desc = re.search(r"<meta property=\"og:description\" content=\"([^\"]+)\"", og_html, re.I)
            og_title = re.search(r"<meta property=\"og:title\" content=\"([^\"]+)\"", og_html, re.I)
            og_img = re.search(r"<meta property=\"og:image\" content=\"([^\"]+)\"", og_html, re.I)
            if og_desc:
                desc_txt = html.unescape(og_desc.group(1))
                if not result.get("creator"):
                    u_m = re.search(r"-\s*([A-Za-z0-9._]+)\s+on\s+", desc_txt)
                    if u_m:
                        result["creator"] = u_m.group(1).strip()
                if not result.get("caption"):
                    q_m = re.search(r":\s*\"([\s\S]+)\"\.?\s*$", desc_txt)
                    result["caption"] = q_m.group(1).strip() if q_m else desc_txt.strip()
            if og_title and not result.get("title"):
                result["title"] = html.unescape(og_title.group(1)).strip()
            if og_img and not result.get("thumbnailUrl"):
                result["thumbnailUrl"] = html.unescape(og_img.group(1))

    return result


def clean_subtitle_text(raw_sub: str) -> str:
    """Strips VTT/SRT timestamps and duplicate lines into clean spoken transcript text."""
    lines: List[str] = []
    for ln in raw_sub.splitlines():
        s = ln.strip()
        if not s or s.startswith("WEBVTT") or s.startswith("Kind:") or s.startswith("Language:"):
            continue
        if re.match(r"^\d+$", s) or "-->" in s:
            continue
        s = re.sub(r"<[^>]+>", "", s).strip()
        if s and (not lines or lines[-1] != s):
            lines.append(s)
    return " ".join(lines)


def resolve_with_ytdlp(url: str, platform: str, cookie: Optional[str], download_media: bool) -> Dict[str, Any]:
    """
    Uses yt-dlp (from /app/applet/.pylibs with curl_cffi Chrome impersonation & Node JS runtime)
    to extract metadata, subtitles/transcripts, and compact MP4 video + keyframes.
    """
    out: Dict[str, Any] = {}
    temp_dir = tempfile.mkdtemp(prefix="mykitchen-ytdlp-")

    env = os.environ.copy()
    existing_pypath = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{PYLIBS_DIR}:{existing_pypath}" if existing_pypath else PYLIBS_DIR

    try:
        cookie_header = None
        if cookie and cookie.strip():
            c_str = cookie.strip()
            cookie_header = c_str if "=" in c_str else f"sessionid={c_str}"

        base_cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "-4",
            "--js-runtimes", "node",
            "--no-playlist",
            "--no-warnings",
        ]
        if HAS_CFFI and platform in ("tiktok", "instagram"):
            base_cmd.extend(["--impersonate", "chrome"])
        if cookie_header:
            base_cmd.extend(["--add-header", f"Cookie: {cookie_header}"])

        dump_cmd = base_cmd + ["--dump-json", "--skip-download", url]
        proc = subprocess.run(dump_cmd, capture_output=True, text=True, timeout=12, env=env)
        meta = None
        if proc.returncode == 0 and proc.stdout.strip():
            first_line = proc.stdout.strip().splitlines()[0]
            meta = json.loads(first_line)

        if meta:
            caption = (meta.get("description") or meta.get("title") or "").strip()
            title = (meta.get("title") or caption[:80] or "").strip()
            creator = meta.get("uploader") or meta.get("channel") or meta.get("creator") or meta.get("uploader_id")
            out["sourceId"] = meta.get("id") or url
            out["caption"] = caption
            out["description"] = caption
            out["title"] = title
            out["creator"] = creator
            out["thumbnailUrl"] = meta.get("thumbnail")
            out["directVideoUrl"] = meta.get("url") or meta.get("direct_url")
            out["duration"] = meta.get("duration")

            need_video = download_media and not has_substantive_recipe_text(caption)
        else:
            # If metadata dump failed (e.g. IP block or login wall), don't waste 20s running a second yt-dlp download
            return out

        if need_video:
            dl_path = os.path.join(temp_dir, "video.%(ext)s")
            dl_cmd = base_cmd + [
                "--max-filesize", "25M",
                "-f", "b[filesize<20M]/b[height<=720]/bestvideo[height<=720]+bestaudio/best",
                "--merge-output-format", "mp4",
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs", "en.*,es.*,fr.*,de.*,it.*,pt.*,ja.*,ko.*",
                "--sub-format", "vtt/srt/best",
                "-o", dl_path,
                url,
            ]

            subprocess.run(dl_cmd, capture_output=True, text=True, timeout=18, env=env)

            for fname in os.listdir(temp_dir):
                if fname.endswith(".vtt") or fname.endswith(".srt"):
                    try:
                        with open(os.path.join(temp_dir, fname), "r", encoding="utf-8", errors="ignore") as sf:
                            transcript = clean_subtitle_text(sf.read())
                            if len(transcript) > 20:
                                combined_cap = (out.get("caption") or "") + "\n\n[Spoken Audio Transcript]:\n" + transcript
                                out["caption"] = combined_cap.strip()
                                out["description"] = out["caption"]
                                break
                    except Exception:
                        pass

            for fname in os.listdir(temp_dir):
                if (
                    fname.startswith("video.")
                    and not fname.endswith(".part")
                    and not fname.endswith(".ytdl")
                    and not fname.endswith(".vtt")
                    and not fname.endswith(".srt")
                ):
                    full_p = os.path.join(temp_dir, fname)
                    with open(full_p, "rb") as vf:
                        raw_vbytes = vf.read()
                    out.update(compress_video_bytes_for_gemini(raw_vbytes))
                    break
    except Exception as e:
        out["ytdlpError"] = str(e)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

    return out


def resolve(url: str, platform: str, cookie: Optional[str] = None, download_media: bool = True) -> Dict[str, Any]:
    if not is_safe_public_url(url):
        return {"error": "UNSAFE_OR_INVALID_URL", "platform": platform}

    res: Dict[str, Any] = {}

    if platform == "instagram":
        m = re.search(r"/(?:reel|reels|p)/([A-Za-z0-9_-]+)", url)
        shortcode = m.group(1) if m else None
        if shortcode:
            ig_embed = resolve_instagram_embed(shortcode)
            res.update(ig_embed)
            if not res.get("description") and res.get("caption"):
                res["description"] = res["caption"]

            if res.get("directVideoUrl") and download_media and not has_substantive_recipe_text(res.get("caption") or ""):
                vbytes = http_get_bytes(res["directVideoUrl"], timeout=10)
                if vbytes:
                    res.update(compress_video_bytes_for_gemini(vbytes))

        if cookie or (not res.get("videoBase64") and not has_substantive_recipe_text(res.get("caption") or "")):
            ytdlp_res = resolve_with_ytdlp(url, platform, cookie, download_media)
            for k, v in ytdlp_res.items():
                if v and not res.get(k):
                    res[k] = v

    elif platform == "tiktok":
        # 1. Try fast TikWM API first (resolves caption, creator, cover, and MP4 stream in ~2s even when TikTok blocks datacenter IPs)
        res = resolve_tiktok_tikwm(url, download_media=download_media)

        # 2. If TikWM didn't resolve caption or video, try yt-dlp
        if not res.get("caption") and not res.get("videoBase64"):
            ytdlp_res = resolve_with_ytdlp(url, platform, cookie, download_media)
            for k, v in ytdlp_res.items():
                if v and not res.get(k):
                    res[k] = v

        # 3. Enrich with TikTok oEmbed if still missing caption/creator
        if not res.get("caption"):
            oembed_url = f"https://www.tiktok.com/oembed?url={urllib.parse.quote(url)}"
            oembed_raw = http_get(oembed_url, timeout=5)
            if oembed_raw:
                try:
                    odata = json.loads(oembed_raw)
                    if odata.get("title"):
                        res["caption"] = odata.get("title") or ""
                        res["description"] = res["caption"]
                        res["title"] = odata.get("title") or "TikTok Recipe"
                    if odata.get("author_name") and not res.get("creator"):
                        res["creator"] = odata.get("author_name")
                    if odata.get("thumbnail_url") and not res.get("thumbnailUrl"):
                        res["thumbnailUrl"] = odata.get("thumbnail_url")
                except Exception:
                    pass
    else:
        # YouTube: run yt-dlp with Node JS runtime + subtitle extraction + compact MP4 compression
        res = resolve_with_ytdlp(url, platform, cookie, download_media)

    res["platform"] = platform
    res["sourceId"] = res.get("sourceId") or url
    res["resolverUsed"] = "python_open_source_resolver"
    return res


def main() -> None:
    parser = argparse.ArgumentParser(description="Open-source recipe media & metadata resolver")
    parser.add_argument("url", help="Target social post URL")
    parser.add_argument("platform", choices=["instagram", "tiktok", "youtube"], help="Platform type")
    parser.add_argument("--cookie", default=None, help="Optional session cookie")
    parser.add_argument("--no-download", action="store_true", help="Skip downloading video bytes")
    args = parser.parse_args()

    result = resolve(
        url=args.url,
        platform=args.platform,
        cookie=args.cookie,
        download_media=not args.no_download,
    )
    sys.stdout.write(json.dumps(result))
    sys.stdout.flush()


if __name__ == "__main__":
    main()
