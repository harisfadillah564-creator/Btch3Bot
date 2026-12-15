#!/usr/bin/env python3
"""
Bot absensi MagangHub Monev + pengingat Telegram.

Perintah:
  python monev_bot.py reminder --slot 17:00
  python monev_bot.py poll
  python monev_bot.py status
  python monev_bot.py test-login
  python monev_bot.py send-test
  python monev_bot.py get-chat-id

Semua kredensial dibaca dari environment variable / GitHub Secrets.
Tidak ada kredensial yang ditulis ke file atau log.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import traceback
from datetime import date, datetime
from typing import Any
from urllib.parse import parse_qs, unquote, urljoin, urlparse
from zoneinfo import ZoneInfo

import requests


def _load_dotenv() -> None:
    """Muat .env lokal tanpa menimpa environment yang sudah ada.

    Di GitHub Actions file ini tidak ada, jadi tidak berpengaruh.
    """
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    try:
        with open(path, encoding="utf-8") as handle:
            lines = handle.readlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.startswith("export "):
            key = key[7:].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv()

API_BASE = os.getenv(
    "MONEV_API_BASE", "https://monev-api.maganghub.kemnaker.go.id/api/v1"
).rstrip("/")
APP_BASE = os.getenv(
    "MONEV_APP_BASE", "https://monev.maganghub.kemnaker.go.id"
).rstrip("/")
SSO_BASE = os.getenv(
    "MONEV_SSO_BASE", "https://account.kemnaker.go.id"
).rstrip("/")
TZ = ZoneInfo(os.getenv("TZ_NAME", "Asia/Jakarta"))
USER_AGENT = os.getenv(
    "USER_AGENT",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
)

MIN_CHARS = 100
DEFAULT_SLOT = "17:00"
VALID_SLOTS = ("16:00", "17:00", "19:00", "20:00", "21:00")

HARI = ("Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu")
BULAN = (
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
)

FIELD_LABELS = {
    "activity": "Uraian aktivitas",
    "lesson": "Pembelajaran yang diperoleh",
    "obstacle": "Kendala yang dialami",
}

LABEL_RE = re.compile(
    r"^\s*("
    r"uraian(?:\s+(?:aktivitas|kegiatan))?|aktivitas|kegiatan|activity|"
    r"pembelajaran(?:\s+yang\s+(?:diperoleh|didapat))?|lesson(?:\s+learned)?|"
    r"kendala(?:\s+yang\s+(?:dialami|dihadapi))?|obstacles?"
    r")\s*[:\-]\s*(.*)$",
    re.IGNORECASE,
)

SLOT_HEADLINE = {
    "16:00": "Pengingat: siapkan laporan harian hari ini.",
    "17:00": "Saatnya pulang. Sudah isi laporan harian hari ini?",
    "19:00": "Pengingat: laporan harianmu belum tercatat.",
    "20:00": "Masih ada waktu. Jangan tunggu sampai 23:59.",
    "21:00": "Sisa ±3 jam sebelum batas 23:59 WIB.",
}


class MonevError(RuntimeError):
    """Kesalahan yang aman ditampilkan ke pengguna."""

    def __init__(self, message: str, *, status: int | None = None, payload: Any = None):
        super().__init__(message)
        self.status = status
        self.payload = payload


class TelegramError(RuntimeError):
    pass


def now() -> datetime:
    return datetime.now(TZ)


def need_env(name: str) -> str:
    value = (os.getenv(name) or "").strip()
    if not value:
        raise MonevError(f"Secret/env {name} belum diisi.")
    return value


def new_client(debug: bool = False) -> "MonevClient":
    username = (os.getenv("MONEV_USERNAME") or "").strip()
    password = os.getenv("MONEV_PASSWORD") or ""
    if not username or not password:
        raise MonevError("MONEV_USERNAME / MONEV_PASSWORD belum diisi di Secrets.")
    return MonevClient(username, password, debug=debug)


def tanggal_id(value: date) -> str:
    return f"{HARI[value.weekday()]}, {value.day} {BULAN[value.month - 1]} {value.year}"


def parse_date(value: Any) -> date:
    if isinstance(value, str) and len(value) >= 10:
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            pass
    return now().date()


def is_weekend(value: date) -> bool:
    return value.weekday() >= 5


def _env_bool(name: str, default: str = "true") -> bool:
    return (os.getenv(name, default) or default).strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


def skip_weekend() -> bool:
    return _env_bool("SKIP_WEEKEND", "true")


def skip_if_done() -> bool:
    """Lewati pengingat kalau absensi hari ini sudah tercatat."""
    return _env_bool("SKIP_IF_DONE", "true")


def slot_from_clock() -> str:
    hour = now().hour
    if hour <= 16:
        return "16:00"
    if hour <= 17:
        return "17:00"
    if hour <= 19:
        return "19:00"
    if hour <= 20:
        return "20:00"
    return "21:00"


class MonevClient:
    """Klien HTTP untuk API Monev, termasuk login SSO SIAPkerja."""

    def __init__(self, username: str, password: str, debug: bool = False):
        self.username = username
        self.password = password
        self.debug = debug
        self.http = requests.Session()
        self.http.headers.update(
            {
                "User-Agent": USER_AGENT,
                "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
            }
        )
        self.token: str | None = None
        self._home: dict[str, Any] | None = None
        self._build_id: str | None = None

    # ------------------------------------------------------------- debug log
    def _log(self, message: str) -> None:
        if self.debug:
            print(f"[debug] {message}", file=sys.stderr, flush=True)

    @staticmethod
    def _url_summary(url: str | None) -> str:
        """Tampilkan host/path/nama query, tanpa nilai rahasia."""
        if not url:
            return "-"
        parsed = urlparse(url)
        keys = sorted(parse_qs(parsed.query))
        query = f"?{','.join(keys)}" if keys else ""
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path}{query}"

    def _redact(self, text: str) -> str:
        if self.username:
            return text.replace(self.username, "***")
        return text

    def _log_response(self, label: str, r: requests.Response) -> None:
        if not self.debug:
            return
        ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip() or "-"
        line = f"{label}: HTTP {r.status_code} ({ctype})"
        location = r.headers.get("Location")
        if location:
            line += f" -> {self._url_summary(urljoin(SSO_BASE, location))}"
        self._log(line)
        if "json" not in ctype:
            text = r.text or ""
            title = re.search(r"<title>(.*?)</title>", text, re.S | re.I)
            if title:
                clean_title = " ".join(title.group(1).split())[:120]
                self._log(f"{label}: title={clean_title}")
            lowered = text.lower()
            if "just a moment" in lowered or "cf-chl" in lowered:
                self._log(f"{label}: terdeteksi halaman challenge WAF/Cloudflare")
            return
        try:
            data = r.json()
        except ValueError:
            return
        if not isinstance(data, dict):
            return
        self._log(f"{label}: key JSON={sorted(data)}")
        message = data.get("message")
        if isinstance(message, str) and message:
            self._log(f"{label}: message={self._redact(message)}")
        for key in ("data", "errors"):
            value = data.get(key)
            if not isinstance(value, dict):
                continue
            self._log(f"{label}: {key} key={sorted(value)}")
            if key != "data":
                continue
            for redirect_key in ("redirect_uri", "redirect_url", "redirectUrl"):
                redirect = value.get(redirect_key)
                if isinstance(redirect, str):
                    self._log(
                        f"{label}: redirect={self._url_summary(redirect)}"
                    )
            error = value.get("error")
            if isinstance(error, str) and error:
                self._log(f"{label}: data.error={self._redact(error)}")

    @staticmethod
    def _csrf_token(text: str | None) -> str | None:
        match = re.search(r'name="csrf-token"\s+content="([^"]+)"', text or "")
        return match.group(1) if match else None

    def _xsrf_headers(self) -> dict[str, str]:
        """Laravel juga menerima token dari cookie XSRF-TOKEN."""
        value = self.http.cookies.get("XSRF-TOKEN")
        if not value:
            return {}
        token = unquote(value)
        return {"X-XSRF-TOKEN": token, "X-CSRF-TOKEN": token}

    # ------------------------------------------------------------------ login
    def login(self) -> str:
        """Login ulang dari nol, lalu simpan Bearer token."""
        self.http.cookies.clear()
        self.token = None
        self._home = None

        build_id = self._build_id_value()
        headers = {
            "Accept": "application/json",
            "Origin": APP_BASE,
            "Referer": f"{APP_BASE}/",
        }
        if build_id:
            headers["X-Frontend-Build-ID"] = build_id
        r = self.http.get(
            f"{API_BASE}/auth/login",
            timeout=30,
            headers=headers,
        )
        self._log_response("GET /auth/login", r)
        if r.status_code >= 400:
            raise MonevError(
                f"Gagal memulai login Monev (HTTP {r.status_code}).",
                status=r.status_code,
            )
        auth_url = self._auth_url(r)
        if not auth_url:
            raise MonevError("Monev tidak mengembalikan URL login SSO.")
        auth_url = urljoin(APP_BASE, auth_url)
        self._log(f"URL SSO: {self._url_summary(auth_url)}")

        # Buka halaman SSO: membuat session + cookie monev_oauth_state.
        r = self.http.get(
            auth_url,
            timeout=30,
            headers={"Accept": "text/html,application/xhtml+xml"},
        )
        self._log_response("GET halaman login SSO", r)
        if r.status_code >= 400:
            raise MonevError(
                f"Halaman SSO tidak bisa dibuka (HTTP {r.status_code}).",
                status=r.status_code,
            )
        sso_page_url = r.url or auth_url
        csrf = self._csrf_token(r.text)
        self._log(f"Halaman login SSO: {self._url_summary(sso_page_url)} csrf={'ada' if csrf else 'tidak ada'}")

        redirect = self._post_login(sso_page_url, csrf)
        if not redirect:
            # Akun mungkin perlu menyetujui consent OAuth.
            self._log("Login tidak memberi redirect; mencoba consent OAuth.")
            r = self.http.get(
                auth_url,
                timeout=30,
                headers={"Accept": "text/html,application/xhtml+xml"},
            )
            self._log_response("GET ulang halaman SSO", r)
            redirect = self._post_authorize(
                r.url or auth_url, self._csrf_token(r.text) or csrf
            )

        if not redirect:
            raise MonevError(
                "Login SSO berhasil, tetapi tidak ada redirect OAuth. "
                "Coba login manual sekali di browser, lalu jalankan ulang."
            )

        token = self._exchange(redirect, auth_url)
        self.token = token
        return token

    @staticmethod
    def _auth_url(r: requests.Response) -> str | None:
        text = (r.text or "").strip().strip('"')
        if text.startswith("http"):
            return text
        try:
            data = r.json()
        except ValueError:
            return None
        if isinstance(data, str) and data.startswith("http"):
            return data
        if not isinstance(data, dict):
            return None
        candidates = [data]
        if isinstance(data.get("data"), dict):
            candidates.append(data["data"])
        for obj in candidates:
            for key in ("redirectUrl", "redirect_url", "redirect_uri", "url"):
                value = obj.get(key)
                if isinstance(value, str) and value.startswith("http"):
                    return value
        return None

    def _post_login(self, auth_url: str, csrf: str | None = None) -> str | None:
        headers = {
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Origin": SSO_BASE,
            "Referer": auth_url,
        }
        headers.update(self._xsrf_headers())
        if csrf:
            headers["X-CSRF-TOKEN"] = csrf
        url = f"{SSO_BASE}/auth/login"
        payload = {"username": self.username, "password": self.password}

        r = self.http.post(
            url, json=payload, headers=headers, timeout=30, allow_redirects=False
        )
        self._log_response("POST /auth/login SSO", r)
        if r.status_code == 419:
            headers.update(self._csrf_headers(auth_url))
            r = self.http.post(
                url, json=payload, headers=headers, timeout=30, allow_redirects=False
            )
            self._log_response("POST /auth/login SSO (retry CSRF)", r)

        if r.status_code == 422:
            raise MonevError(self._login_error(r))
        if r.status_code == 429:
            raise MonevError("Terlalu banyak percobaan login. Coba lagi beberapa menit.")
        if r.status_code in (403, 503):
            raise MonevError(
                "SSO menolak request (HTTP "
                f"{r.status_code}). Kemungkinan WAF/Cloudflare atau IP runner diblokir. "
                "Coba lagi, atau jalankan dari runner/VPS lain.",
                status=r.status_code,
            )
        if r.status_code >= 400:
            raise MonevError(
                f"Login SSO gagal (HTTP {r.status_code}).", status=r.status_code
            )

        # Sebagian versi SSO membalas 200 dengan data.error, bukan HTTP 422.
        try:
            data = r.json()
        except ValueError:
            data = None
        if isinstance(data, dict) and isinstance(data.get("data"), dict):
            error = data["data"].get("error")
            if error:
                raise MonevError(f"Login SIAPkerja ditolak: {error}")
        return self._extract_redirect(r)

    def _post_authorize(self, referer: str, csrf: str | None = None) -> str | None:
        headers = {
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Origin": SSO_BASE,
            "Referer": referer,
        }
        headers.update(self._xsrf_headers())
        if csrf:
            headers["X-CSRF-TOKEN"] = csrf
        url = f"{SSO_BASE}/auth"
        r = self.http.post(url, json={}, headers=headers, timeout=30, allow_redirects=False)
        self._log_response("POST /auth (consent)", r)
        if r.status_code == 419:
            headers.update(self._csrf_headers(referer))
            r = self.http.post(
                url, json={}, headers=headers, timeout=30, allow_redirects=False
            )
            self._log_response("POST /auth (consent, retry CSRF)", r)
        if r.status_code == 401:
            raise MonevError(
                "Sesi SSO tidak valid saat menyetujui akses (HTTP 401). "
                "Coba login manual sekali di browser, lalu jalankan ulang."
            )
        if r.status_code >= 400:
            return None
        return self._extract_redirect(r)

    def _csrf_headers(self, page_url: str) -> dict[str, str]:
        try:
            r = self.http.get(
                page_url,
                timeout=30,
                headers={"Accept": "text/html,application/xhtml+xml"},
            )
            token = self._csrf_token(r.text)
            if token:
                return {"X-CSRF-TOKEN": token}
        except requests.RequestException:
            pass
        return {}

    @staticmethod
    def _login_error(r: requests.Response) -> str:
        try:
            data = r.json()
        except ValueError:
            data = {}
        message = data.get("message") if isinstance(data, dict) else None
        errors = data.get("errors") if isinstance(data, dict) else None
        if isinstance(errors, dict):
            for value in errors.values():
                if isinstance(value, list) and value:
                    message = value[0]
                    break
        return f"Login SIAPkerja ditolak: {message or 'username/password salah.'}"

    @staticmethod
    def _extract_redirect(r: requests.Response) -> str | None:
        location = r.headers.get("Location")
        if location:
            return urljoin(SSO_BASE, location)
        try:
            data = r.json()
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        candidates = [data]
        if isinstance(data.get("data"), dict):
            candidates.append(data["data"])
        for obj in candidates:
            for key in (
                "redirect_uri",
                "redirect_url",
                "redirectUrl",
                "url",
                "location",
            ):
                value = obj.get(key)
                if isinstance(value, str) and value:
                    return urljoin(SSO_BASE, value)
        return None

    @staticmethod
    def _https_sso(url: str) -> str:
        """Naikkan http://account.kemnaker.go.id ke https."""
        parsed = urlparse(url)
        sso = urlparse(SSO_BASE)
        if (
            parsed.scheme == "http"
            and sso.scheme == "https"
            and parsed.hostname == sso.hostname
        ):
            return "https://" + url[len("http://") :]
        return url

    def _exchange(self, redirect: str, auth_url: str) -> str:
        last = "tidak ada redirect"
        for attempt in range(1, 4):
            redirect = self._https_sso(urljoin(SSO_BASE, redirect))
            query = parse_qs(urlparse(redirect).query)
            code = (query.get("code") or [None])[0]
            state = (query.get("state") or [None])[0]
            if code and state:
                self._log(
                    f"Callback OAuth diterima: {self._url_summary(redirect)}"
                )
                return self._callback(code, state)

            self._log(
                f"Redirect {attempt} bukan callback: {self._url_summary(redirect)}"
            )
            # redirect_uri ternyata halaman consent, bukan callback.
            r = self.http.get(
                redirect,
                timeout=30,
                headers={"Accept": "text/html,application/xhtml+xml"},
            )
            self._log_response("GET halaman consent SSO", r)
            self._log(f"URL akhir setelah GET: {self._url_summary(r.url)}")
            if r.status_code >= 400:
                last = f"GET consent HTTP {r.status_code}"
                break

            # Kadang SSO langsung mengarahkan ke callback Monev.
            final_query = parse_qs(urlparse(r.url).query)
            final_code = (final_query.get("code") or [None])[0]
            final_state = (final_query.get("state") or [None])[0]
            if final_code and final_state:
                self._log("Callback ditemukan di URL akhir redirect.")
                return self._callback(final_code, final_state)

            new_redirect = self._post_authorize(
                redirect, self._csrf_token(r.text)
            )
            if not new_redirect:
                last = "POST /auth tidak memberi redirect"
                break
            redirect = new_redirect

        raise MonevError(
            f"Tidak bisa menyelesaikan OAuth SSO ({last}). "
            "Buka Monev di browser, setujui akses jika diminta, lalu coba lagi. "
            "Untuk detail, jalankan test-login --debug."
        )

    def _callback(self, code: str, state: str) -> str:
        headers = {
            "Accept": "application/json",
            "Origin": APP_BASE,
            "Referer": f"{APP_BASE}/sso/callback",
        }
        build_id = self._build_id_value()
        if build_id:
            headers["X-Frontend-Build-ID"] = build_id
        r = self.http.get(
            f"{API_BASE}/auth/login/callback",
            params={"code": code, "state": state},
            headers=headers,
            timeout=30,
            allow_redirects=False,
        )
        self._log_response("GET /auth/login/callback", r)
        if r.status_code >= 400:
            raise MonevError(
                f"Pertukaran kode SSO gagal (HTTP {r.status_code}).",
                status=r.status_code,
            )
        if r.is_redirect:
            location = urljoin(APP_BASE, r.headers["Location"])
            self._log(
                f"Callback redirect ke {self._url_summary(location)}; refresh token."
            )
            self.http.get(
                location,
                timeout=30,
                headers={"Accept": "text/html,application/xhtml+xml"},
            )
            return self._refresh_token()

        try:
            data = r.json()
        except ValueError:
            raise MonevError("Callback SSO tidak mengembalikan JSON.")
        token = None
        if isinstance(data, dict):
            token = data.get("access_token")
            if not token and isinstance(data.get("data"), dict):
                token = data["data"].get("access_token")
        if not token:
            raise MonevError("Callback SSO tidak mengembalikan access token.")
        self._log("Callback: access token diterima.")
        return str(token)

    def _refresh_token(self) -> str:
        headers = {
            "Accept": "application/json",
            "Origin": APP_BASE,
            "Referer": f"{APP_BASE}/",
        }
        build_id = self._build_id_value()
        if build_id:
            headers["X-Frontend-Build-ID"] = build_id
        r = self.http.post(
            f"{API_BASE}/auth/refresh",
            headers=headers,
            timeout=30,
        )
        if r.status_code >= 400:
            raise MonevError("Session SSO tidak bisa di-refresh.")
        data = r.json()
        token = data.get("access_token") if isinstance(data, dict) else None
        if not token and isinstance(data.get("data"), dict):
            token = data["data"].get("access_token")
        if not token:
            raise MonevError("Refresh SSO tidak mengembalikan access token.")
        return str(token)

    # -------------------------------------------------------------------- API
    def _build_id_value(self) -> str | None:
        if self._build_id is not None:
            return self._build_id or None
        try:
            r = self.http.get(APP_BASE, timeout=20)
            # Frontend Nuxt memakai buildId: "..." (tanpa tanda kutip di key).
            match = re.search(
                r"buildId[\"']?\s*[:=]\s*[\"']([^\"']+)", r.text
            )
            self._build_id = match.group(1) if match else ""
            self._log(
                "Build ID frontend: "
                + ("ditemukan" if self._build_id else "tidak ditemukan")
            )
        except requests.RequestException:
            self._build_id = ""
        return self._build_id or None

    def _api(
        self,
        method: str,
        path: str,
        *,
        retry: bool = True,
        **kwargs: Any,
    ) -> Any:
        if not self.token:
            self.login()

        headers = dict(kwargs.pop("headers", {}))
        headers["Authorization"] = f"Bearer {self.token}"
        headers.setdefault("Accept", "application/json")
        headers.setdefault("X-Requested-With", "XMLHttpRequest")
        headers.setdefault("Origin", APP_BASE)
        headers.setdefault("Referer", f"{APP_BASE}/")
        build_id = self._build_id_value()
        if build_id:
            headers.setdefault("X-Frontend-Build-ID", build_id)

        r = self.http.request(
            method,
            f"{API_BASE}{path}",
            headers=headers,
            timeout=30,
            **kwargs,
        )

        if r.status_code == 401 and retry:
            self.login()
            return self._api(method, path, retry=False, **kwargs)
        if r.status_code >= 400:
            raise self._api_error(r)
        if r.status_code == 204 or not r.content:
            return None
        try:
            return r.json()
        except ValueError:
            return r.text

    @staticmethod
    def _api_error(r: requests.Response) -> MonevError:
        try:
            data = r.json()
        except ValueError:
            data = {}
        message = "Permintaan gagal"
        errors = None
        if isinstance(data, dict):
            message = data.get("message") or data.get("error") or message
            errors = data.get("errors")
        if isinstance(errors, dict):
            details = []
            for key, value in errors.items():
                if isinstance(value, list):
                    value = ", ".join(str(item) for item in value)
                details.append(f"{key}: {value}")
            if details:
                message = f"{message} ({'; '.join(details)})"
        message = f"{message} (HTTP {r.status_code})"
        return MonevError(str(message), status=r.status_code, payload=data)

    def home(self, refresh: bool = True) -> dict[str, Any]:
        if refresh or self._home is None:
            data = self._api("GET", "/users/me/home")
            value = data.get("data", data) if isinstance(data, dict) else {}
            self._home = value if isinstance(value, dict) else {}
        return self._home or {}

    def me(self) -> dict[str, Any]:
        data = self._api("GET", "/users/me")
        value = data.get("data", data) if isinstance(data, dict) else {}
        return value if isinstance(value, dict) else {}

    def submit_today(
        self,
        activity: str,
        lesson: str,
        obstacle: str,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        home = self.home(refresh=True)
        if home.get("is_holiday") or home.get("is_scheduled_off_day"):
            return {"ok": False, "reason": "holiday", "home": home}
        if home.get("has_attendance") or home.get("has_daily_log"):
            return {"ok": False, "reason": "already", "home": home}

        day = str(home.get("date") or now().date().isoformat())[:10]
        today = now().date().isoformat()
        if day != today:
            raise MonevError(
                f"Tanggal server ({day}) berbeda dari tanggal WIB ({today}). "
                "Bot tidak mengirim agar tidak salah tanggal. "
                "Coba lagi atau isi manual di Monev."
            )
        payload = {
            "date": day,
            "status": "PRESENT",
            "activity_log": activity.strip(),
            "lesson_learned": lesson.strip(),
            "obstacles": obstacle.strip(),
        }

        # Pengaman terakhir: jangan pernah mengirim field kosong/pendek.
        for key, label in (
            ("activity_log", "Uraian aktivitas"),
            ("lesson_learned", "Pembelajaran"),
            ("obstacles", "Kendala"),
        ):
            if len(payload[key]) < MIN_CHARS:
                raise MonevError(
                    f"{label} kurang dari {MIN_CHARS} karakter; tidak dikirim."
                )

        if dry_run:
            return {
                "ok": True,
                "reason": "dry_run",
                "home": home,
                "date": day,
                "payload": payload,
            }

        data = self._api("POST", "/attendances/with-daily-log", json=payload)
        return {
            "ok": True,
            "reason": "submitted",
            "home": home,
            "date": day,
            "data": data,
        }


class Telegram:
    def __init__(self, token: str):
        self.token = token
        self.base = f"https://api.telegram.org/bot{token}"

    def call(self, method: str, **params: Any) -> Any:
        try:
            r = requests.post(f"{self.base}/{method}", json=params, timeout=30)
        except requests.RequestException as exc:
            raise TelegramError(f"Telegram tidak bisa dihubungi: {exc}") from exc
        try:
            data = r.json()
        except ValueError:
            raise TelegramError(f"Respons Telegram tidak valid (HTTP {r.status_code}).")
        if not data.get("ok"):
            raise TelegramError(
                f"Telegram {method}: {data.get('description', 'gagal')}"
            )
        return data.get("result")

    def send(
        self,
        chat_id: int | str,
        text: str,
        *,
        reply_markup: dict[str, Any] | None = None,
        reply_to: int | None = None,
    ) -> Any:
        params: dict[str, Any] = {
            "chat_id": chat_id,
            "text": text,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        }
        if reply_markup:
            params["reply_markup"] = reply_markup
        if reply_to:
            params["reply_to_message_id"] = reply_to
        return self.call("sendMessage", **params)

    def updates(self, offset: int | None = None) -> list[dict[str, Any]]:
        params: dict[str, Any] = {
            "timeout": 0,
            "allowed_updates": ["message"],
        }
        if offset is not None:
            params["offset"] = offset
        result = self.call("getUpdates", **params)
        return result if isinstance(result, list) else []

    def confirm(self, offset: int) -> None:
        # Memanggil getUpdates dengan offset menandai update sebelumnya sudah dibaca.
        self.call("getUpdates", offset=offset, timeout=0, limit=1)


# --------------------------------------------------------------------- format
def esc(value: Any) -> str:
    return html.escape(str(value), quote=False)


def status_line(home: dict[str, Any] | None) -> str:
    if not home:
        return "❔ belum bisa dicek otomatis"
    if home.get("is_holiday") or home.get("is_scheduled_off_day"):
        return "🎉 hari libur / off-day"
    if home.get("has_attendance") or home.get("has_daily_log"):
        return "✅ sudah tercatat"
    return "❌ belum tercatat"


def help_text(chat_id: int | str | None = None) -> str:
    extra = ""
    if chat_id is not None:
        extra = (
            f"\n\nChat ID kamu: <code>{esc(chat_id)}</code>\n"
            "Simpan sebagai secret <code>TELEGRAM_CHAT_ID</code>."
        )
    return (
        "🤖 <b>Bot Absensi Monev MagangHub</b>\n\n"
        "<b>/absen</b> — kirim laporan hari ini\n"
        "Format:\n"
        "<code>/absen\n"
        "Uraian: ...\n"
        "Pembelajaran: ...\n"
        "Kendala: ...</code>\n"
        f"Setiap kolom minimal <b>{MIN_CHARS} karakter</b>.\n\n"
        "<b>/status</b> — cek status absensi hari ini\n"
        "<b>/id</b> — lihat Chat ID\n"
        "<b>/help</b> — bantuan\n\n"
        "Bot hanya mengirim teks yang kamu tulis sendiri. "
        "Pastikan isinya benar sebelum dikirim."
        f"{extra}"
    )


def parse_absen(text: str) -> tuple[dict[str, str], str]:
    """Kembalikan (nilai per field, status: ok/partial/empty)."""
    split = text.split(maxsplit=1)
    body = split[1] if len(split) > 1 else ""
    if not body.strip():
        return {}, "empty"

    # Dukung satu baris: Uraian: ... | Pembelajaran: ... | Kendala: ...
    if "\n" not in body and "|" in body:
        body = "\n".join(part.strip() for part in body.split("|"))

    buckets: dict[str, list[str]] = {
        "activity": [],
        "lesson": [],
        "obstacle": [],
    }
    current: str | None = None
    for raw in body.splitlines():
        match = LABEL_RE.match(raw)
        if match:
            label = match.group(1).lower()
            if label.startswith(("uraian", "aktivitas", "kegiatan", "activity")):
                current = "activity"
            elif label.startswith(("pembelajaran", "lesson")):
                current = "lesson"
            else:
                current = "obstacle"
            value = match.group(2).strip()
            if value:
                buckets[current].append(value)
        elif current is not None:
            buckets[current].append(raw.rstrip())

    values = {key: "\n".join(parts).strip() for key, parts in buckets.items()}
    if all(values.values()):
        return values, "ok"

    # Fallback: tiga bagian dipisah tanda pipa tanpa label.
    if "|" in body:
        chunks = [chunk.strip() for chunk in body.split("|")]
        if len(chunks) == 3 and all(chunks):
            return dict(zip(("activity", "lesson", "obstacle"), chunks)), "ok"

    return values, "partial"


def validate_fields(values: dict[str, str]) -> list[tuple[str, int]]:
    errors: list[tuple[str, int]] = []
    for key, label in FIELD_LABELS.items():
        length = len((values.get(key) or "").strip())
        if length < MIN_CHARS:
            errors.append((label, length))
    return errors


def validation_text(errors: list[tuple[str, int]]) -> str:
    lines = ["❌ <b>Belum bisa dikirim.</b>", ""]
    for label, length in errors:
        lines.append(f"• {esc(label)}: <b>{length}</b>/{MIN_CHARS} karakter")
    lines.extend(
        [
            "",
            "Kirim ulang dengan format:",
            "<code>/absen",
            "Uraian: ...",
            "Pembelajaran: ...",
            "Kendala: ...</code>",
        ]
    )
    return "\n".join(lines)


def reminder_text(slot: str, home: dict[str, Any] | None) -> str:
    day = parse_date(home.get("date") if home else None)
    headline = SLOT_HEADLINE.get(slot, "Jangan lupa isi laporan harian.")
    return (
        "⏰ <b>Pengingat Absensi MagangHub</b>\n"
        f"📅 {esc(tanggal_id(day))} · <b>{esc(slot)} WIB</b>\n\n"
        f"{esc(headline)}\n"
        f"Status: {status_line(home)}\n"
        "Batas: <b>23:59 WIB</b>\n\n"
        "<b>Isi lewat bot:</b>\n"
        "<code>/absen\n"
        "Uraian: ...\n"
        "Pembelajaran: ...\n"
        "Kendala: ...</code>\n"
        f"(min. {MIN_CHARS} karakter per kolom)\n\n"
        f'<a href="{APP_BASE}/dashboard/riwayat?action=today">Buka form Monev</a>'
    )


def status_text(home: dict[str, Any]) -> str:
    day = parse_date(home.get("date"))
    lines = [
        "📊 <b>Status Absensi Hari Ini</b>",
        f"📅 {esc(tanggal_id(day))}",
        f"Kehadiran: {status_line(home)}",
    ]
    if home.get("is_holiday"):
        lines.append("Keterangan: hari libur nasional / cuti bersama.")
    if home.get("is_scheduled_off_day"):
        lines.append("Keterangan: hari libur jadwal magang.")
    lines.append(
        f'\n<a href="{APP_BASE}/dashboard/riwayat?action=today">Buka Monev</a>'
    )
    return "\n".join(lines)


def absen_ok_text(result: dict[str, Any]) -> str:
    day = parse_date(result.get("date") or result.get("home", {}).get("date"))
    return (
        "✅ <b>Absensi berhasil dikirim</b>\n"
        f"📅 {esc(tanggal_id(day))}\n"
        "Status: <b>Hadir</b>\n"
        "Laporan: menunggu peninjauan mentor.\n\n"
        "Cek kembali di Monev untuk memastikan."
    )


def _preview(value: str, limit: int = 1000) -> str:
    if len(value) <= limit:
        return value
    return value[:limit] + "…"


def dry_run_text(result: dict[str, Any]) -> str:
    payload = result.get("payload") or {}
    day = parse_date(result.get("date"))
    activity = str(payload.get("activity_log") or "")
    lesson = str(payload.get("lesson_learned") or "")
    obstacle = str(payload.get("obstacles") or "")
    return (
        "🧪 <b>MODE UJI — laporan TIDAK dikirim.</b>\n"
        f"📅 {esc(tanggal_id(day))}\n"
        "Status: <b>Hadir (PRESENT)</b>\n\n"
        f"<b>Uraian aktivitas</b> ({len(activity)} karakter):\n"
        f"{esc(_preview(activity))}\n\n"
        f"<b>Pembelajaran</b> ({len(lesson)} karakter):\n"
        f"{esc(_preview(lesson))}\n\n"
        f"<b>Kendala</b> ({len(obstacle)} karakter):\n"
        f"{esc(_preview(obstacle))}\n\n"
        "Tidak ada request POST ke Monev. Pesan uji ini sudah diproses; "
        "untuk mengirim sungguhan, <b>kirim ulang</b> <code>/absen</code> "
        "lalu jalankan mode <code>poll</code> tanpa opsi dry-run."
    )


def absen_already_text(home: dict[str, Any] | None) -> str:
    day = parse_date(home.get("date") if home else None)
    return (
        "ℹ️ <b>Kehadiran hari ini sudah tercatat.</b>\n"
        f"📅 {esc(tanggal_id(day))}\n"
        "Tidak dikirim ulang agar tidak dobel.\n\n"
        "Kalau laporan harian belum lengkap atau perlu revisi, "
        f'buka <a href="{APP_BASE}/dashboard/riwayat?action=today">Monev → Riwayat</a>.'
    )


def holiday_text(home: dict[str, Any] | None) -> str:
    day = parse_date(home.get("date") if home else None)
    return (
        "🎉 <b>Hari ini libur / off-day.</b>\n"
        f"📅 {esc(tanggal_id(day))}\n"
        "Tidak perlu mengisi laporan harian."
    )


def monev_button() -> dict[str, Any]:
    return {
        "inline_keyboard": [
            [
                {
                    "text": "📝 Buka form Monev",
                    "url": f"{APP_BASE}/dashboard/riwayat?action=today",
                }
            ]
        ]
    }


# -------------------------------------------------------------------- commands
def cmd_reminder(args: argparse.Namespace) -> int:
    slot = args.slot or slot_from_clock()
    if slot not in VALID_SLOTS:
        slot = DEFAULT_SLOT

    if not args.force and skip_weekend() and is_weekend(now().date()):
        print("Weekend: pengingat dilewati (SKIP_WEEKEND=true).")
        return 0

    home: dict[str, Any] | None = None
    if (os.getenv("MONEV_USERNAME") or "").strip() and os.getenv("MONEV_PASSWORD"):
        try:
            client = new_client()
            client.login()
            home = client.home()
        except Exception as exc:  # fail-open: pengingat tetap dikirim
            print(f"WARN: gagal cek status Monev: {exc}")
    else:
        print("WARN: kredensial Monev kosong; kirim pengingat generik.")

    if home and not args.force:
        if home.get("is_holiday") or home.get("is_scheduled_off_day"):
            print("Hari libur/off-day: pengingat dilewati.")
            return 0
        if skip_if_done() and (home.get("has_attendance") or home.get("has_daily_log")):
            print("Sudah absen: pengingat dilewati.")
            return 0

    token = need_env("TELEGRAM_BOT_TOKEN")
    chat_id = need_env("TELEGRAM_CHAT_ID")
    Telegram(token).send(
        chat_id,
        reminder_text(slot, home),
        reply_markup=monev_button(),
    )
    print(f"Pengingat {slot} WIB terkirim.")
    return 0


def cmd_poll(args: argparse.Namespace) -> int:
    dry_run = bool(getattr(args, "dry_run", False))
    if dry_run:
        print("MODE UJI: /absen hanya divalidasi, tidak dikirim ke Monev.")
    tg = Telegram(need_env("TELEGRAM_BOT_TOKEN"))
    updates = tg.updates()
    if not updates:
        print("Tidak ada pesan baru.")
        return 0

    allowed_chat = (os.getenv("TELEGRAM_CHAT_ID") or "").strip()
    allowed_user = (os.getenv("TELEGRAM_ALLOWED_USER_ID") or "").strip()
    client: MonevClient | None = None
    last_id = 0

    def get_client() -> MonevClient:
        nonlocal client
        if client is None:
            client = new_client()
            client.login()
        return client

    for update in updates:
        last_id = max(last_id, int(update.get("update_id") or 0))
        message = update.get("message") or {}
        chat = message.get("chat") or {}
        chat_id = chat.get("id")
        text = (message.get("text") or "").strip()
        if chat_id is None or not text:
            continue

        command = text.split()[0].split("@")[0].lower()

        if allowed_chat and str(chat_id) != allowed_chat:
            continue
        if allowed_user and str((message.get("from") or {}).get("id")) != allowed_user:
            continue

        if not allowed_chat and command not in ("/start", "/id"):
            try:
                tg.send(
                    chat_id,
                    "🔒 Bot belum dikonfigurasi. Kirim /start untuk melihat Chat ID.",
                )
            except Exception as exc:
                print(f"WARN: gagal kirim pesan onboarding: {exc}")
            continue

        try:
            if command in ("/start", "/help"):
                tg.send(chat_id, help_text(chat_id if not allowed_chat else None))

            elif command == "/id":
                user_id = (message.get("from") or {}).get("id")
                tg.send(
                    chat_id,
                    f"Chat ID: <code>{esc(chat_id)}</code>\n"
                    f"User ID: <code>{esc(user_id)}</code>",
                )

            elif command == "/status":
                home = get_client().home()
                tg.send(chat_id, status_text(home))

            elif command == "/absen":
                # Jangan kirim laporan untuk hari yang salah kalau pesan
                # baru diproses setelah tengah malam.
                sent_at = message.get("date")
                if sent_at:
                    sent_ts = int(sent_at)
                    try:
                        max_age = int(
                            os.getenv("MAX_MESSAGE_AGE_HOURS", "12") or "12"
                        )
                    except ValueError:
                        max_age = 12
                    if now().timestamp() - sent_ts > max_age * 3600:
                        tg.send(
                            chat_id,
                            "⌛ <b>Pesan ini sudah terlalu lama.</b>\n"
                            "Bot tidak mengirimnya agar tidak salah tanggal. "
                            "Kirim ulang <code>/absen</code>; bot memeriksa "
                            "pesan setiap 10 menit sepanjang hari.",
                        )
                        continue
                    sent_day = datetime.fromtimestamp(sent_ts, TZ).date()
                    if sent_day != now().date():
                        tg.send(
                            chat_id,
                            "⌛ <b>Pesan ini bukan untuk hari ini.</b>\n"
                            "Batas pengisian adalah 23:59 WIB. "
                            "Silakan isi laporan hari ini sebelum batas waktu.",
                        )
                        continue

                values, parse_state = parse_absen(text)
                if parse_state == "empty":
                    tg.send(chat_id, help_text())
                    continue
                errors = validate_fields(values)
                if errors:
                    tg.send(chat_id, validation_text(errors))
                    continue

                result = get_client().submit_today(
                    values["activity"],
                    values["lesson"],
                    values["obstacle"],
                    dry_run=dry_run,
                )
                if result["reason"] == "submitted":
                    tg.send(chat_id, absen_ok_text(result))
                elif result["reason"] == "dry_run":
                    tg.send(chat_id, dry_run_text(result))
                elif result["reason"] == "already":
                    tg.send(chat_id, absen_already_text(result["home"]))
                else:
                    tg.send(chat_id, holiday_text(result["home"]))

            else:
                tg.send(chat_id, help_text())

        except Exception as exc:
            print(f"ERROR memproses {command}: {exc}")
            traceback.print_exc()
            try:
                tg.send(
                    chat_id,
                    f"❌ <b>Gagal</b>\n{esc(exc)}\n\n"
                    f'Coba lagi atau isi manual di <a href="{APP_BASE}">Monev</a>.',
                )
            except Exception as send_exc:
                print(f"WARN: gagal kirim pesan error: {send_exc}")

    if last_id:
        try:
            tg.confirm(last_id + 1)
        except Exception as exc:
            print(f"WARN: gagal konfirmasi update Telegram: {exc}")

    return 0


def cmd_status(args: argparse.Namespace) -> int:
    client = new_client()
    client.login()
    print(status_text(client.home()))
    return 0


def _safe_home(home: dict[str, Any]) -> dict[str, Any]:
    """Ambil hanya field status, tanpa isi laporan pribadi."""
    safe: dict[str, Any] = {
        key: home.get(key)
        for key in (
            "date",
            "has_attendance",
            "has_daily_log",
            "is_holiday",
            "is_scheduled_off_day",
        )
        if key in home
    }
    attendance = home.get("attendance")
    if isinstance(attendance, dict):
        safe["attendance"] = {
            key: attendance.get(key)
            for key in ("id", "status", "approval_status", "daily_log_state")
            if key in attendance
        }
    log = home.get("log")
    if isinstance(log, dict):
        safe["log"] = {
            key: log.get(key) for key in ("id", "state") if key in log
        }
    return safe


def cmd_test_login(args: argparse.Namespace) -> int:
    client = new_client(debug=bool(getattr(args, "debug", False)))
    client.login()
    home = client.home()
    try:
        me = client.me()
    except Exception as exc:
        print(f"WARN: /users/me gagal diakses: {exc}")
        me = {}
    safe_user = {
        key: me.get(key)
        for key in (
            "id",
            "user_type",
            "internship_start_date",
            "internship_end_date",
        )
        if key in me
    }
    print("✅ Login Monev berhasil.")
    print(
        json.dumps(
            {"user": safe_user, "home": _safe_home(home)},
            indent=2,
            ensure_ascii=False,
            default=str,
        )
    )
    return 0


def cmd_send_test(args: argparse.Namespace) -> int:
    tg = Telegram(need_env("TELEGRAM_BOT_TOKEN"))
    tg.send(
        need_env("TELEGRAM_CHAT_ID"),
        "✅ <b>Tes bot berhasil.</b>\n\n"
        "Bot siap menerima <code>/absen</code> dan <code>/status</code>.",
        reply_markup=monev_button(),
    )
    print("Pesan tes terkirim.")
    return 0


def cmd_get_chat_id(args: argparse.Namespace) -> int:
    tg = Telegram(need_env("TELEGRAM_BOT_TOKEN"))
    updates = tg.updates()
    if not updates:
        print("Belum ada pesan. Kirim /start ke bot, lalu jalankan lagi.")
        return 0
    seen: set[tuple[Any, Any, Any]] = set()
    for update in updates:
        message = update.get("message") or {}
        chat = message.get("chat") or {}
        chat_id = chat.get("id")
        if chat_id is None:
            continue
        key = (chat_id, chat.get("type"), chat.get("title") or chat.get("username"))
        if key in seen:
            continue
        seen.add(key)
        print(
            f"chat_id={chat_id} type={chat.get('type')} "
            f"name={chat.get('title') or chat.get('first_name') or chat.get('username')}"
        )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Bot absensi MagangHub Monev + pengingat Telegram."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    reminder = sub.add_parser("reminder", help="Kirim pengingat ke Telegram.")
    reminder.add_argument(
        "--slot",
        default=None,
        help="16:00 / 17:00 / 19:00 / 20:00 / 21:00",
    )
    reminder.add_argument(
        "--force", action="store_true", help="Kirim meski sudah absen atau hari libur."
    )
    reminder.set_defaults(func=cmd_reminder)

    poll = sub.add_parser("poll", help="Proses pesan Telegram yang masuk.")
    poll.add_argument(
        "--dry-run",
        action="store_true",
        help="Validasi /absen dan kirim pratinjau, tanpa mengirim ke Monev.",
    )
    poll.set_defaults(func=cmd_poll)

    status = sub.add_parser("status", help="Cetak status absensi hari ini.")
    status.set_defaults(func=cmd_status)

    test_login = sub.add_parser("test-login", help="Tes login dan akses API Monev.")
    test_login.add_argument(
        "--debug",
        action="store_true",
        help="Tampilkan langkah OAuth (tanpa kredensial/token).",
    )
    test_login.set_defaults(func=cmd_test_login)

    send_test = sub.add_parser("send-test", help="Kirim pesan tes ke Telegram.")
    send_test.set_defaults(func=cmd_send_test)

    get_chat = sub.add_parser("get-chat-id", help="Lihat Chat ID dari pesan terbaru.")
    get_chat.set_defaults(func=cmd_get_chat_id)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except MonevError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    except TelegramError as exc:
        print(f"ERROR Telegram: {exc}", file=sys.stderr)
        return 1
    except requests.RequestException as exc:
        print(f"ERROR jaringan: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
