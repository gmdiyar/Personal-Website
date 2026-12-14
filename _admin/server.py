"""
Local admin server for the site.

    python _admin/server.py            (or double-click _admin/start-admin.bat)

Serves the site at http://127.0.0.1:5190/ and the editor at
http://127.0.0.1:5190/_admin/ . It only works on this computer:

  * it listens on 127.0.0.1, so other machines cannot connect;
  * it refuses any request whose Host header is not localhost/127.0.0.1
    (blocks DNS-rebinding tricks from web pages);
  * every write needs a secret token that is generated on each start and
    only handed to the editor page, plus a same-origin Origin header,
    so other websites open in your browser cannot write files.

The folder is named "_admin" so GitHub Pages (Jekyll) does not publish it.
Uses only the Python standard library.
"""

import http.server
import json
import mimetypes
import os
import re
import secrets
import shutil
import socketserver
import sys
import time
import urllib.parse
import urllib.request
import webbrowser

HOST = "127.0.0.1"
PORT = int(os.environ.get("ADMIN_PORT", "5190"))

ADMIN_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.dirname(ADMIN_DIR)
UPLOAD_DIR = os.path.join(SITE_DIR, "assets", "uploads")
BACKUP_DIR = os.path.join(ADMIN_DIR, "backups")
TOKEN = secrets.token_urlsafe(32)

TEXT_EXT = {".html", ".css", ".js", ".json", ".txt", ".md", ".svg"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".svg", ".ico"}
MODEL_EXT = {".stl"}
MEDIA_EXT = IMAGE_EXT | MODEL_EXT
FONT_DIR = os.path.join(SITE_DIR, "assets", "fonts")
FONT_MAGIC = {".woff2": (b"wOF2",), ".woff": (b"wOFF",), ".ttf": (b"\0\1\0\0", b"true"), ".otf": (b"OTTO", b"\0\1\0\0")}
FONT_LIST = os.path.join(ADMIN_DIR, "google-fonts.json")   # the searchable list, refreshed monthly
MAX_UPLOAD = 95 * 1024 * 1024   # GitHub refuses files over 100 MB
mimetypes.add_type("model/stl", ".stl")
for _ext in FONT_MAGIC:
    mimetypes.add_type("font/" + _ext[1:], _ext)
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
SKIP_DIRS = {".git", "_admin", "_archive", "node_modules"}


def site_path(rel):
    """Resolve a site-relative path, refusing anything outside the site or inside _admin/.git."""
    rel = urllib.parse.unquote(rel or "").replace("\\", "/").lstrip("/")
    full = os.path.realpath(os.path.join(SITE_DIR, rel))
    root = os.path.realpath(SITE_DIR)
    if full != root and not full.startswith(root + os.sep):
        raise PermissionError("outside the site")
    parts = os.path.relpath(full, root).replace("\\", "/").split("/")
    if parts and parts[0] in {".git", "_admin"}:
        raise PermissionError("protected folder")
    return full


def backup(full):
    if not os.path.isfile(full):
        return
    os.makedirs(BACKUP_DIR, exist_ok=True)
    rel = os.path.relpath(full, SITE_DIR).replace(os.sep, "__")
    shutil.copy2(full, os.path.join(BACKUP_DIR, f"{time.strftime('%Y%m%d-%H%M%S')}__{rel}"))
    # keep the newest 200 backups
    files = sorted(os.listdir(BACKUP_DIR))
    for old in files[:-200]:
        os.remove(os.path.join(BACKUP_DIR, old))


def safe_name(name):
    base, ext = os.path.splitext(os.path.basename(name or "image"))
    base = re.sub(r"[^A-Za-z0-9._-]+", "-", base).strip("-.") or "image"
    return base[:80], ext.lower()


def google_fonts():
    """Names, categories and weights of the fonts on Google Fonts, most used first."""
    if os.path.isfile(FONT_LIST) and time.time() - os.path.getmtime(FONT_LIST) < 30 * 86400:
        with open(FONT_LIST, encoding="utf-8") as f:
            return json.load(f)
    try:
        req = urllib.request.Request("https://fonts.google.com/metadata/fonts", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            text = r.read().decode("utf-8")
        out = []
        for f in sorted(json.loads(text[text.index("{"):])["familyMetadataList"], key=lambda f: f.get("popularity", 9999)):
            if re.search(r"Material (Icons|Symbols)|Emoji|Barcode", f["family"]):
                continue
            axis = next((a for a in f.get("axes", []) if a["tag"] == "wght"), None)
            styles = list(f["fonts"])
            out.append({"family": f["family"], "category": f["category"],
                        "range": [int(axis["min"]), int(axis["max"])] if axis else None,
                        "weights": [int(s) for s in styles if s.isdigit()],
                        "italics": [int(s[:-1]) for s in styles if s.endswith("i")]})
        with open(FONT_LIST, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False)
        return out
    except (OSError, ValueError, KeyError):
        if os.path.isfile(FONT_LIST):   # offline: an old list is better than none
            with open(FONT_LIST, encoding="utf-8") as f:
                return json.load(f)
        raise


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "SiteAdmin/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=SITE_DIR, **kw)

    # ---------- guards ----------
    def guard(self, write=False):
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            self.fail(403, "local only")
            return False
        if self.headers.get("Host", "") not in ALLOWED_HOSTS:
            self.fail(403, "bad host")
            return False
        if write:
            origin = self.headers.get("Origin", "")
            if origin not in {f"http://{h}" for h in ALLOWED_HOSTS}:
                self.fail(403, "bad origin")
                return False
            if not secrets.compare_digest(self.headers.get("X-Admin-Token", ""), TOKEN):
                self.fail(403, "bad token")
                return False
        return True

    def fail(self, code, msg):
        self.send_json({"error": msg}, code)

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        # the editor always sees fresh files
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("  " + (fmt % args) + "\n")

    def body(self, limit):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("too large")
        return self.rfile.read(n)

    # ---------- GET ----------
    def do_GET(self):
        if not self.guard():
            return
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        try:
            if url.path in ("/_admin", "/_admin/", "/_admin/index.html"):
                return self.serve_editor()
            if url.path in ("/_admin/editor.css", "/_admin/editor.js"):
                return self.serve_admin_asset(url.path.rsplit("/", 1)[1])
            if url.path.startswith("/_admin/"):
                return self.fail(404, "not found")
            if url.path == "/__api/pages":
                return self.send_json(self.list_files({".html"}))
            if url.path == "/__api/files":
                return self.send_json(self.list_files({".html", ".css", ".js"}))
            if url.path == "/__api/uploads":
                return self.send_json(self.list_uploads())
            if url.path == "/__api/google-fonts":
                try:
                    return self.send_json(google_fonts())
                except (OSError, ValueError, KeyError):
                    return self.fail(502, "could not reach Google Fonts")
            if url.path == "/__api/file":
                full = site_path(q.get("path", [""])[0])
                if os.path.splitext(full)[1].lower() not in TEXT_EXT:
                    return self.fail(400, "not a text file")
                if not os.path.isfile(full):
                    return self.send_json({"exists": False, "text": ""})
                with open(full, encoding="utf-8") as f:
                    return self.send_json({"exists": True, "text": f.read()})
            if url.path.startswith("/__api/"):
                return self.fail(404, "unknown")
            # protect the admin folder and .git from the plain file server
            site_path(url.path)
            return super().do_GET()
        except PermissionError as e:
            return self.fail(403, str(e))

    def serve_editor(self):
        with open(os.path.join(ADMIN_DIR, "editor.html"), encoding="utf-8") as f:
            html = f.read().replace("__ADMIN_TOKEN__", TOKEN)
        body = html.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(body)

    def serve_admin_asset(self, name):
        path = os.path.join(ADMIN_DIR, name)
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(name)[0] or "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def list_files(self, exts):
        out = []
        for root, dirs, files in os.walk(SITE_DIR):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
            for fn in files:
                if os.path.splitext(fn)[1].lower() in exts:
                    out.append(os.path.relpath(os.path.join(root, fn), SITE_DIR).replace(os.sep, "/"))
        return sorted(out, key=lambda p: (p.count("/"), p))

    def list_uploads(self):
        if not os.path.isdir(UPLOAD_DIR):
            return []
        items = []
        for fn in sorted(os.listdir(UPLOAD_DIR), key=lambda n: -os.path.getmtime(os.path.join(UPLOAD_DIR, n))):
            ext = os.path.splitext(fn)[1].lower()
            if ext in MEDIA_EXT:
                items.append({"name": fn, "path": f"assets/uploads/{fn}", "size": os.path.getsize(os.path.join(UPLOAD_DIR, fn)),
                              "kind": "model" if ext in MODEL_EXT else "image"})
        return items

    def do_HEAD(self):
        if not self.guard():
            return
        try:
            site_path(urllib.parse.urlparse(self.path).path)
        except PermissionError as e:
            return self.fail(403, str(e))
        return super().do_HEAD()

    # ---------- POST ----------
    def do_POST(self):
        if not self.guard(write=True):
            return
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        try:
            if url.path == "/__api/file":
                full = site_path(q.get("path", [""])[0])
                if os.path.splitext(full)[1].lower() not in TEXT_EXT:
                    return self.fail(400, "not a text file")
                text = self.body(20 * 1024 * 1024).decode("utf-8").replace("\r\n", "\n")
                # keep the file's existing line endings so git diffs stay small
                if os.path.isfile(full):
                    with open(full, "rb") as f:
                        if b"\r\n" in f.read(65536):
                            text = text.replace("\n", "\r\n")
                backup(full)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                with open(full, "w", encoding="utf-8", newline="") as f:
                    f.write(text)
                return self.send_json({"ok": True})
            if url.path == "/__api/upload":
                base, ext = safe_name(q.get("name", [""])[0])
                if ext not in MEDIA_EXT:
                    return self.fail(400, "images or .stl models only: " + ", ".join(sorted(MEDIA_EXT)))
                data = self.body(MAX_UPLOAD)
                os.makedirs(UPLOAD_DIR, exist_ok=True)
                name, i = base + ext, 2
                while os.path.exists(os.path.join(UPLOAD_DIR, name)):
                    name, i = f"{base}-{i}{ext}", i + 1
                with open(os.path.join(UPLOAD_DIR, name), "wb") as f:
                    f.write(data)
                web = make_web_model(os.path.join(UPLOAD_DIR, name)) if ext in MODEL_EXT else None
                return self.send_json({"ok": True, "path": f"assets/uploads/{name}", "name": name, "web": web})
            if url.path == "/__api/upload-font":
                base, ext = safe_name(q.get("name", [""])[0])
                data = self.body(20 * 1024 * 1024)
                if not data.startswith(FONT_MAGIC.get(ext, ())):
                    return self.fail(400, "not a font file (.woff2, .woff, .ttf or .otf)")
                os.makedirs(FONT_DIR, exist_ok=True)
                name, i = base + ext, 2
                while os.path.exists(os.path.join(FONT_DIR, name)):
                    name, i = f"{base}-{i}{ext}", i + 1
                with open(os.path.join(FONT_DIR, name), "wb") as f:
                    f.write(data)
                return self.send_json({"ok": True, "path": f"assets/fonts/{name}"})
            if url.path == "/__api/delete-font":
                base, ext = safe_name(q.get("name", [""])[0])
                full = os.path.join(FONT_DIR, base + ext)
                if ext in FONT_MAGIC and os.path.isfile(full):
                    os.makedirs(BACKUP_DIR, exist_ok=True)
                    shutil.move(full, os.path.join(BACKUP_DIR, f"{time.strftime('%Y%m%d-%H%M%S')}__deleted__{base}{ext}"))
                return self.send_json({"ok": True})
            if url.path == "/__api/delete-page":
                # only an entry's own page (personal/<form>/<entry>.html); it moves to the backups
                rel = q.get("path", [""])[0]
                if not re.fullmatch(r"personal/[\w-]+/[\w-]+\.html", rel):
                    return self.fail(400, "not an entry page")
                full = site_path(rel)
                if os.path.isfile(full):
                    os.makedirs(BACKUP_DIR, exist_ok=True)
                    shutil.move(full, os.path.join(BACKUP_DIR, f"{time.strftime('%Y%m%d-%H%M%S')}__deleted__{rel.replace('/', '__')}"))
                return self.send_json({"ok": True})
            if url.path == "/__api/delete-upload":
                base, ext = safe_name(q.get("name", [""])[0])
                full = os.path.join(UPLOAD_DIR, base + ext)
                companions = [base + ext] + ([base + ".web.bin"] if ext in MODEL_EXT else [])
                for fn in companions:
                    full = os.path.join(UPLOAD_DIR, fn)
                    if os.path.isfile(full):
                        os.makedirs(BACKUP_DIR, exist_ok=True)
                        shutil.move(full, os.path.join(BACKUP_DIR, f"{time.strftime('%Y%m%d-%H%M%S')}__deleted__{fn}"))
                return self.send_json({"ok": True})
            return self.fail(404, "unknown")
        except PermissionError as e:
            return self.fail(403, str(e))
        except (ValueError, UnicodeDecodeError) as e:
            return self.fail(400, str(e))


def make_web_model(stl_path):
    """Write the compact .web.bin next to an .stl (see stlweb.py). Needs numpy; skipped without it."""
    try:
        sys.path.insert(0, ADMIN_DIR)
        import stlweb
        r = stlweb.convert(stl_path)
        print(f"  Web model: {os.path.basename(r['out'])} ({r['bytes'] / 1e6:.1f} MB)")
        return f"assets/uploads/{os.path.basename(r['out'])}"
    except ImportError:
        print("  numpy is not installed, so models are served as plain .stl (slower). Install it with: pip install numpy")
    except Exception as e:  # a bad file must not take the server down
        print(f"  Could not make a web model for {os.path.basename(stl_path)}: {e}")
    return None


def make_missing_web_models():
    if not os.path.isdir(UPLOAD_DIR):
        return
    for fn in os.listdir(UPLOAD_DIR):
        if fn.lower().endswith(".stl"):
            src = os.path.join(UPLOAD_DIR, fn)
            out = src[:-4] + ".web.bin"
            if not os.path.exists(out) or os.path.getmtime(out) < os.path.getmtime(src):
                make_web_model(src)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def main():
    try:
        httpd = Server((HOST, PORT), Handler)
    except OSError:
        print(f"Port {PORT} is busy. Is the admin already running? (set ADMIN_PORT to use another port)")
        sys.exit(1)
    url = f"http://127.0.0.1:{PORT}/_admin/"
    print(f"\n  Site admin running (this computer only)\n  Editor: {url}\n  Site:   http://127.0.0.1:{PORT}/\n  Stop with Ctrl+C\n")
    make_missing_web_models()
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")


if __name__ == "__main__":
    main()
