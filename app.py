#!/usr/bin/env python3
"""
ArtechCMS - web management for Artech voice loggers.
Flask app: multi-device management, scheduled auto-download, browser playback.
"""
import os, io, json, time, threading, subprocess, sys
from flask import (Flask, request, jsonify, send_file, Response,
                   render_template, abort, session, redirect, url_for)
from functools import wraps
from werkzeug.security import generate_password_hash, check_password_hash
from artech.db import DB
from artech import protocol, downloader
from artech.session import SessionManager
from artech import tls

BASE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE, "data")
REC_ROOT = os.path.join(BASE, "recordings")
DB_PATH = os.path.join(DATA_DIR, "artechcms.db")
GITHUB_REPO = "https://github.com/virutkod97/ArtechCMS"

os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(REC_ROOT, exist_ok=True)

app = Flask(__name__, template_folder="templates", static_folder="static")
db = DB(DB_PATH)

# ------------------------------------------------------------------ auth / users
def _session_secret():
    sk = db.get_setting("session_secret")
    if not sk:
        sk = os.urandom(24).hex(); db.set_setting("session_secret", sk)
    return sk

app.secret_key = _session_secret()
app.config.update(PERMANENT_SESSION_LIFETIME=7*24*3600)

if db.count_users() == 0:                       # first run: default admin
    db.create_user("admin", generate_password_hash("admin"), full_name="",
                   is_admin=1, can_manage=1, all_devices=1)

def current_user():
    uid = session.get("uid")
    return db.get_user(uid) if uid else None

OPEN_PATHS = ("/login", "/logout", "/static/", "/favicon.ico", "/ca.crt")

@app.before_request
def _guard():
    path = request.path
    if any(path == p or path.startswith(p) for p in OPEN_PATHS):
        return
    if not current_user():
        if path.startswith("/api/"):
            return jsonify({"error": "unauthorized", "login": True}), 401
        return redirect(url_for("login", next=path))

def login_required(fn):
    @wraps(fn)
    def w(*a, **k):
        if not current_user():
            return jsonify({"error": "unauthorized"}), 401
        return fn(*a, **k)
    return w

def admin_required(fn):
    @wraps(fn)
    def w(*a, **k):
        u = current_user()
        if not u or not u.get("is_admin"):
            return jsonify({"error": "Chỉ quản trị viên được phép."}), 403
        return fn(*a, **k)
    return w

def require_device(did):
    """abort 403 if the current user can't access this device."""
    if not db.user_can_access(current_user(), did):
        abort(403, "Không có quyền với thiết bị này.")

def require_manage():
    u = current_user()
    if not (u and (u.get("is_admin") or u.get("can_manage"))):
        abort(403, "Không có quyền thêm/sửa/xóa thiết bị.")

@app.errorhandler(403)
@app.errorhandler(404)
def _api_err(e):
    if request.path.startswith("/api/"):
        return jsonify({"error": getattr(e, "description", str(e))}), e.code
    return e


_log_lines = []
def log(*a):
    line = "[%s] %s" % (time.strftime("%H:%M:%S"), " ".join(str(x) for x in a))
    _log_lines.append(line)
    del _log_lines[:-400]
    print(line, flush=True)


# ------------------------------------------------------------------ per-device busy lock
# The device allows only a few concurrent 6066 sessions, so only ONE operation
# (download / call-log / fetch / test) may talk to a given device at a time.
_dev_locks = {}
_dev_locks_guard = threading.Lock()

def _dev_lock(did):
    with _dev_locks_guard:
        lk = _dev_locks.get(did)
        if lk is None:
            lk = _dev_locks[did] = threading.Lock()
        return lk

def device_busy(did):
    return _dev_lock(did).locked()

# stop requests for running download jobs (checked between/during transfers)
_stop_flags = {}

def _stop_flag(did):
    with _dev_locks_guard:
        ev = _stop_flags.get(did)
        if ev is None:
            ev = _stop_flags[did] = threading.Event()
        return ev


# ------------------------------------------------------------------ online status
# Per-device reachability, refreshed by the scheduler health-check every ~20s and
# by every real operation.  up=True (green) / False (red) / None (unknown, e.g. paused).
_online = {}

def _set_online(did, up, msg=""):
    """Lưu trạng thái và PHÁT HIỆN chuyển trạng thái để ghi sự kiện + tự tải bù.
    Sự kiện mất/khôi phục được lưu trong DB (bảng conn_events) nên thời điểm mất
    kết nối là thời điểm thật, không bị đặt lại khi phần mềm khởi động lại.
    - True/None -> False: ghi 'mất kết nối' (nếu chưa có sự kiện mở thì down_ts=now).
    - False -> True: đóng sự kiện (up_ts=now) và tự tải bù từ down_ts GỐC đến hiện tại.
    - False -> None (tạm dừng): bỏ cảnh báo đang mở."""
    prev = _online.get(did, {}).get("up", None)
    _online[did] = {"up": up, "ts": int(time.time()), "msg": msg}
    if up == prev:
        return
    now = int(time.time())
    if up is None and prev is False:
        db.conn_drop_open(did)
        return
    if up is False:
        db.conn_open(did, now)            # giữ nguyên down_ts gốc nếu đã có sự kiện mở
        log("[online] thiet bi #%d MAT KET NOI" % did)
    elif up is True and prev is False:
        down_ts = db.conn_close(did, now)
        log("[online] thiet bi #%d KHOI PHUC KET NOI" % did)
        if down_ts:
            db.conn_set_backfill(did, now, _backfill_since(did, down_ts))

def _restore_offline_state():
    """Khi khởi động: thiết bị nào còn sự kiện mất kết nối đang mở trong DB thì coi như
    đang offline từ thời điểm đã lưu. Nhờ vậy lần kết nối lại đầu tiên sẽ đóng đúng sự
    kiện cũ và tải bù từ lúc mất thật, không phải từ lúc phần mềm chạy."""
    for did, down_ts in db.conn_open_devices().items():
        _online[did] = {"up": False, "ts": int(down_ts), "msg": "Mất kết nối từ trước khi khởi động lại"}
    db.conn_prune(time.time() - 90 * 86400)   # giữ lịch sử 90 ngày
_restore_offline_state()

def _get_online(did):
    return _online.get(did, {"up": None, "ts": 0, "msg": ""})

def _start_download(did, dates):
    """Khởi chạy một job tải nền cho thiết bị. Trả False nếu thiết bị đang bận."""
    d = db.get_device(did)
    if not d:
        return False
    lk = _dev_lock(did)
    if not lk.acquire(blocking=False):
        return False
    ev = _stop_flag(did); ev.clear()
    def job():
        try:
            sess = sessions.get(did)
            with sess.lock:
                downloader.run_device(db, d, REC_ROOT, log=log, dates=dates,
                                      should_stop=ev.is_set, sess=sess)
            _set_online(did, sess.is_open(),
                        "Online" if sess.is_open() else "Không đăng nhập được")
        except Exception as e:
            log("loi job tai #%d: %s" % (did, e))
        finally:
            lk.release()
    threading.Thread(target=job, daemon=True).start()
    return True

def _backfill_since(did, down_ts):
    """Tự động tải bù từ ngày mất kết nối đến hôm nay sau khi thiết bị khôi phục."""
    import datetime
    a = datetime.date.fromtimestamp(down_ts)
    b = datetime.date.today()
    dates = [a + datetime.timedelta(days=i) for i in range((b - a).days + 1)]
    if _start_download(did, dates):
        log("[auto] thiet bi #%d: tai bu %s..%s sau khi khoi phuc"
            % (did, a.strftime("%d/%m/%Y"), b.strftime("%d/%m/%Y")))
        return True
    log("[auto] thiet bi #%d: dang ban, se tai bu o chu ky sau" % did)
    return False

RECOVERED_KEEP_SECS = 600   # thông báo "đã khôi phục" chỉ hiện 10 phút rồi tự biến mất

def _conn_events_list():
    """Sự kiện đang hiển thị, mới nhất trước: thiết bị còn mất kết nối luôn hiện;
    đã khôi phục chỉ hiện trong RECOVERED_KEEP_SECS kể từ lúc có lại."""
    return db.conn_list(time.time() - RECOVERED_KEEP_SECS)


# ------------------------------------------------------------------ persistent login sessions
# Mục tiêu: thiết bị LUÔN có đúng 1 phiên của ArtechCMS, không bao giờ để trống,
# nên client khác (biết mật khẩu) không thể tranh phiên.
#   - Lúc rảnh: keepalive giữ phiên (đèn xanh/đỏ).
#   - Khi có thao tác (tải tự động/thủ công, nhật ký, nghe): chính thao tác đó
#     dùng LẠI phiên đang giữ (keepalive tạm ngưng chạm socket) -> đèn vàng.
#     Phiên không bị đóng nên slot không bao giờ trống; xong việc keepalive giữ tiếp.
# `_dev_lock` chặn thao tác chồng nhau của chính ta; `sess.lock` tách keepalive khỏi thao tác.
sessions = SessionManager(lambda did: db.get_device(did), log=log)


# ------------------------------------------------------------------ retention cleanup
def cleanup_recordings():
    """Delete recordings older than the configured retention (in days). 0 = keep forever.
    Returns (deleted_count, freed_bytes)."""
    days = int(db.get_setting("retention_days", 0) or 0)
    if days <= 0:
        return 0, 0
    cutoff = int(time.time()) - days * 86400
    deleted = 0; freed = 0
    for r in db.expired_recordings(cutoff):
        p = r.get("path")
        try:
            if p and os.path.exists(p):
                freed += os.path.getsize(p)
                os.remove(p)
        except Exception as e:
            log("xoa file loi %s: %s" % (p, e))
            continue
        db.delete_recording(r["id"])
        deleted += 1
    if deleted:
        log("don file qua han: xoa %d file (giu %d ngay), giai phong %.1f MB"
            % (deleted, days, freed / 1048576.0))
    db.set_setting("last_cleanup", int(time.time()))
    return deleted, freed


# ------------------------------------------------------------------ scheduler
_sched_stop = threading.Event()

HEALTH_RETRY_DOWN = 180      # giây: sau khi login lỗi, chờ bao lâu mới thử lại (tránh dồn dập làm đầy slot thiết bị)
_probe_backoff = {}          # did -> thời điểm (epoch) sớm nhất được phép thử login lại

def _health_check():
    """Cheap per-device liveness pass. Keeps the held session alive / re-establishes
    it, and records green/red status.

    Quan trọng: KHÔNG thử login lại mỗi vòng (20s) khi thiết bị đang lỗi/đủ kết
    nối — mỗi lần login hỏng vẫn tốn 1 slot trên thiết bị, dồn lại sẽ làm nó đầy
    và chặn cả PhoneRec. Khi lỗi thì lùi lại HEALTH_RETRY_DOWN giây mới thử tiếp."""
    now = time.time()
    for d in db.list_devices():
        did = d["id"]
        if not d["enabled"]:
            _set_online(did, None, "Tạm dừng")        # paused: not checked
            _probe_backoff.pop(did, None)
            continue
        if device_busy(did):
            _set_online(did, True, "Đang hoạt động")   # an op is running => reachable
            continue
        sess = sessions.get(did)
        if not sess.lock.acquire(timeout=1):
            _set_online(did, True, "Đang bận")
            continue
        try:
            if sess.is_open():
                _set_online(did, True, "Online")        # keepalive is holding the session
                _probe_backoff.pop(did, None)
            elif now < _probe_backoff.get(did, 0):
                pass                                    # still in backoff: keep last (red) status, don't probe
            else:
                try:
                    sess.get()                          # (re)connect + login
                    _set_online(did, True, "Online")
                    _probe_backoff.pop(did, None)
                except Exception as e:
                    sess.reset()                        # đóng socket hỏng, không để rò kết nối
                    _probe_backoff[did] = now + HEALTH_RETRY_DOWN
                    _set_online(did, False, "%s (thử lại sau %ds)" % (e, HEALTH_RETRY_DOWN))
        finally:
            sess.lock.release()


def scheduler_loop():
    log("scheduler started")
    while not _sched_stop.is_set():
        try:
            now = int(time.time())
            try:
                _health_check()
            except Exception as e:
                log("health-check error: %s" % e)
            # daily retention cleanup
            if now - int(db.get_setting("last_cleanup", 0) or 0) >= 86400:
                db.set_setting("last_cleanup", now)      # mark before running (avoid tight retry on error)
                try:
                    cleanup_recordings()
                except Exception as e:
                    log("cleanup error: %s" % e)
            for d in db.list_devices():
                if not d["enabled"]:
                    continue
                interval = max(1, int(d["interval_min"] or 15)) * 60
                if now - int(d["last_run"] or 0) < interval:
                    continue
                lk = _dev_lock(d["id"])
                if not lk.acquire(blocking=False):
                    log("bo qua chu ky #%d %s: thiet bi dang ban" % (d["id"], d["name"]))
                    db.set_device_status(d["id"], "Bỏ qua chu kỳ: thiết bị đang bận")  # bump last_run so it retries next interval
                    continue
                try:
                    log("auto-run device #%d %s" % (d["id"], d["name"]))
                    ev = _stop_flag(d["id"]); ev.clear()
                    sess = sessions.get(d["id"])
                    with sess.lock:
                        downloader.run_device(db, d, REC_ROOT, log=log,
                                              should_stop=ev.is_set, sess=sess)
                    _set_online(d["id"], sess.is_open(),
                                "Online" if sess.is_open() else "Không đăng nhập được")
                finally:
                    lk.release()
        except Exception as e:
            log("scheduler error: %s" % e)
        _sched_stop.wait(20)


# ------------------------------------------------------------------ pages
@app.route("/")
def index():
    return render_template("index.html", repo=GITHUB_REPO)


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        name = (request.form.get("username") or "").strip()
        pw = request.form.get("password") or ""
        u = db.get_user_by_name(name)
        if u and check_password_hash(u["pw_hash"], pw):
            session.permanent = True; session["uid"] = u["id"]
            nxt = request.args.get("next") or "/"
            if not nxt.startswith("/"): nxt = "/"
            return redirect(nxt)
        return render_template("login.html", error="Sai tài khoản hoặc mật khẩu."), 401
    if current_user():
        return redirect("/")
    return render_template("login.html", error="")

@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))

@app.route("/api/me")
def api_me():
    u = current_user()
    if not u:
        return jsonify({"error": "unauthorized"}), 401
    return jsonify({"id": u["id"], "username": u["username"], "full_name": u.get("full_name", ""),
                    "is_admin": bool(u["is_admin"]), "can_manage": bool(u["can_manage"]),
                    "all_devices": bool(u["all_devices"])})

@app.route("/api/me/password", methods=["POST"])
def api_change_password():
    u = current_user()
    b = request.get_json(force=True)
    if not check_password_hash(u["pw_hash"], b.get("old") or ""):
        return jsonify({"error": "Mật khẩu hiện tại không đúng."}), 400
    if len(b.get("new") or "") < 4:
        return jsonify({"error": "Mật khẩu mới tối thiểu 4 ký tự."}), 400
    db.update_user(u["id"], {"pw_hash": generate_password_hash(b["new"])})
    return jsonify({"ok": True})

# ---- settings: retention (admin only)
@app.route("/api/settings", methods=["GET"])
@admin_required
def api_get_settings():
    return jsonify({"retention_days": int(db.get_setting("retention_days", 0) or 0),
                    "last_cleanup": int(db.get_setting("last_cleanup", 0) or 0)})

@app.route("/api/settings", methods=["POST"])
@admin_required
def api_set_settings():
    b = request.get_json(force=True)
    if "retention_days" in b:
        try:
            n = max(0, int(b["retention_days"]))
        except Exception:
            return jsonify({"error": "Số ngày không hợp lệ."}), 400
        db.set_setting("retention_days", n)
    return jsonify({"ok": True})

@app.route("/api/cleanup", methods=["POST"])
@admin_required
def api_cleanup_now():
    deleted, freed = cleanup_recordings()
    days = int(db.get_setting("retention_days", 0) or 0)
    if days <= 0:
        return jsonify({"ok": True, "deleted": 0, "msg": "Chưa đặt thời gian lưu (giữ vĩnh viễn)."})
    return jsonify({"ok": True, "deleted": deleted,
                    "msg": "Đã xóa %d file quá %d ngày (giải phóng %.1f MB)." % (deleted, days, freed / 1048576.0)})

# ---- user management (admin only)
@app.route("/api/users", methods=["GET"])
@admin_required
def api_users():
    return jsonify(db.list_users())

@app.route("/api/users", methods=["POST"])
@admin_required
def api_add_user():
    b = request.get_json(force=True)
    name = (b.get("username") or "").strip()
    if not name or not (b.get("password") or ""):
        return jsonify({"error": "Thiếu tên đăng nhập hoặc mật khẩu."}), 400
    if db.get_user_by_name(name):
        return jsonify({"error": "Tên đăng nhập đã tồn tại."}), 400
    uid = db.create_user(name, generate_password_hash(b["password"]), full_name=b.get("full_name", ""),
                         is_admin=int(bool(b.get("is_admin"))), can_manage=int(bool(b.get("can_manage"))),
                         all_devices=int(bool(b.get("all_devices"))), device_ids=b.get("device_ids") or [])
    return jsonify({"id": uid})

@app.route("/api/users/<int:uid>", methods=["PUT"])
@admin_required
def api_update_user(uid):
    b = request.get_json(force=True)
    target = db.get_user(uid)
    if not target:
        return jsonify({"error": "not found"}), 404
    fields = {}
    for k in ("full_name", "is_admin", "can_manage", "all_devices"):
        if k in b: fields[k] = int(bool(b[k])) if k != "full_name" else b[k]
    if b.get("username"):
        other = db.get_user_by_name(b["username"].strip())
        if other and other["id"] != uid:
            return jsonify({"error": "Tên đăng nhập đã tồn tại."}), 400
        fields["username"] = b["username"].strip()
    if b.get("password"):
        fields["pw_hash"] = generate_password_hash(b["password"])
    if "device_ids" in b:
        fields["device_ids"] = b["device_ids"] or []
    # never let the last admin lose admin
    if target["is_admin"] and fields.get("is_admin") == 0:
        admins = [x for x in db.list_users() if x["is_admin"]]
        if len(admins) <= 1:
            return jsonify({"error": "Phải còn ít nhất một quản trị viên."}), 400
    db.update_user(uid, fields)
    return jsonify({"ok": True})

@app.route("/api/users/<int:uid>", methods=["DELETE"])
@admin_required
def api_delete_user(uid):
    u = current_user()
    if uid == u["id"]:
        return jsonify({"error": "Không thể tự xóa tài khoản đang đăng nhập."}), 400
    target = db.get_user(uid)
    if target and target["is_admin"]:
        admins = [x for x in db.list_users() if x["is_admin"]]
        if len(admins) <= 1:
            return jsonify({"error": "Phải còn ít nhất một quản trị viên."}), 400
    db.delete_user(uid)
    return jsonify({"ok": True})


# ------------------------------------------------------------------ device API
@app.route("/api/devices", methods=["GET"])
def api_devices():
    u = current_user()
    devs = db.list_devices()
    out = []
    for d in devs:
        if not db.user_can_access(u, d["id"]):
            continue
        d.pop("password", None)
        d.pop("ftp_pass", None)
        d["recordings"] = db.count_recordings(d["id"])
        d["busy"] = device_busy(d["id"])
        o = _get_online(d["id"])
        d["online"] = o["up"]; d["online_msg"] = o["msg"]
        out.append(d)
    return jsonify(out)

@app.route("/api/devices", methods=["POST"])
def api_add_device():
    require_manage()
    d = request.get_json(force=True)
    if not d.get("name") or not d.get("host"):
        return jsonify({"error": "name and host required"}), 400
    did = db.add_device(d)
    u = current_user()
    if u and not u.get("is_admin") and not u.get("all_devices"):
        db.set_user_devices(u["id"], db.user_device_ids(u["id"]) + [did])   # creator keeps access
    return jsonify({"id": did})

@app.route("/api/devices/<int:did>", methods=["PUT"])
def api_update_device(did):
    require_manage(); require_device(did)
    db.update_device(did, request.get_json(force=True))
    # host/credentials may have changed: drop the old held login and grab a fresh one
    # RIGHT AWAY so the device never has an empty slot (unless it was just paused).
    sessions.drop(did)
    d2 = db.get_device(did)
    if d2 and d2.get("enabled"):
        try:
            s = sessions.get(did)
            with s.lock:
                s.get()
            _set_online(did, True, "Online")
        except Exception as e:
            _probe_backoff[did] = time.time() + HEALTH_RETRY_DOWN
            _set_online(did, False, str(e))
    else:
        _set_online(did, None, "Tạm dừng")
    return jsonify({"ok": True})

@app.route("/api/devices/<int:did>", methods=["DELETE"])
def api_delete_device(did):
    require_manage(); require_device(did)
    sessions.drop(did)   # close + forget the held login before removing the device
    _online.pop(did, None)
    db.delete_device(did)
    return jsonify({"ok": True})

@app.route("/api/devices/<int:did>/download", methods=["POST"])
def api_download_now(did):
    import datetime
    require_device(did)
    d = db.get_device(did)
    if not d:
        return jsonify({"error": "not found"}), 404
    body = request.get_json(silent=True) or {}
    dates = None
    df, dt = body.get("from"), body.get("to")
    if df and dt:
        try:
            a = datetime.datetime.strptime(df, "%Y-%m-%d").date()
            b = datetime.datetime.strptime(dt, "%Y-%m-%d").date()
            if b < a:
                a, b = b, a
            dates = [a + datetime.timedelta(days=i) for i in range((b - a).days + 1)]
        except Exception:
            return jsonify({"error": "from/to phai dang YYYY-MM-DD"}), 400
    if not _start_download(did, dates):
        return jsonify({"ok": False, "busy": True,
                        "msg": "Thiết bị đang bận (có lệnh khác đang chạy). Thử lại sau."}), 409
    rng = ("%s đến %s" % (dates[0].strftime("%d/%m/%Y"), dates[-1].strftime("%d/%m/%Y"))) if dates else ("mặc định (%d ngày)" % int(d.get("lookback_days", 1) or 1))
    return jsonify({"ok": True, "msg": "Đã bắt đầu tải: %s" % rng})

@app.route("/api/devices/<int:did>/stop", methods=["POST"])
def api_stop(did):
    """Ask the running download job of this device to stop."""
    require_device(did)
    if not device_busy(did):
        return jsonify({"ok": False, "msg": "Thiết bị không có lệnh nào đang chạy."})
    _stop_flag(did).set()
    log("yeu cau dung lenh dang chay cua thiet bi #%d" % did)
    return jsonify({"ok": True, "msg": "Đã gửi yêu cầu dừng. Lệnh sẽ dừng trong vài giây."})

@app.route("/api/devices/test", methods=["POST"])
def api_test_unsaved():
    """Test a 6066 login from the form values.
    - Thiết bị MỚI (chưa có id): mở kết nối thử rồi đóng ngay (login_probe).
    - Thiết bị đã lưu (id): KHÔNG nhả phiên đang giữ (để không bao giờ có slot
      trống); chỉ kiểm tra phiên sống và báo kết quả."""
    require_manage()
    b = request.get_json(force=True) or {}
    host = (b.get("host") or "").strip()
    if not host:
        return jsonify({"ok": False, "msg": "Thiếu IP thiết bị."}), 400
    did = b.get("id")
    try: did = int(did) if did else None
    except Exception: did = None
    if did:
        require_device(did)
        lk = _dev_lock(did)
        if not lk.acquire(blocking=False):
            return jsonify({"ok": True, "busy": True,
                            "msg": "Thiết bị đang thao tác (phiên vẫn được giữ)."})
        try:
            sess = sessions.get(did)
            with sess.lock:
                try:
                    if not sess.is_open():
                        sess.get()              # tái lập phiên nếu đang rớt (không để trống slot)
                    res = {"ok": True, "msg": "Kết nối tốt, đang giữ phiên."}
                except Exception as e:
                    res = {"ok": False, "msg": "Đăng nhập thất bại: %s" % e}
        finally:
            lk.release()
        _set_online(did, bool(res.get("ok")), res.get("msg", ""))
        return jsonify(res)
    # new/unsaved device: safe to probe (we hold no session for it yet)
    dev = {"host": host, "port": int(b.get("port") or 6066),
           "user": (b.get("user") or "admin").strip(), "password": b.get("password") or ""}
    return jsonify(protocol.login_probe(dev, log=log))

@app.route("/api/devices/<int:did>/test", methods=["POST"])
def api_test_device(did):
    require_device(did)
    d = db.get_device(did)
    if not d:
        return jsonify({"error": "not found"}), 404
    method = (d.get("method") or "db6066").lower()
    if method == "ftp":
        from artech import ftp_downloader
        user = d.get("ftp_user") or d.get("user", "admin")
        pw = d.get("ftp_pass") or d.get("password", "1111")
        log("[test ftp %s:%s] user=%s" % (d["host"], d.get("ftp_port", 21), user))
        ok, msg = ftp_downloader.probe(d["host"], d.get("ftp_port", 21), user, pw)
        log("[test ftp %s] %s" % (d["host"], msg))
        return jsonify({"ok": ok, "msg": msg})
    # standalone db6066: kiểm tra phiên đang giữ, KHÔNG reset (không để slot trống).
    lk = _dev_lock(did)
    if not lk.acquire(blocking=False):
        return jsonify({"ok": True, "busy": True, "msg": "Thiết bị đang thao tác (phiên vẫn được giữ)."})
    try:
        sess = sessions.get(did)
        with sess.lock:
            try:
                if not sess.is_open():
                    sess.get()
                res = {"ok": True, "msg": "Kết nối tốt, đang giữ phiên."}
            except Exception as e:
                res = {"ok": False, "msg": "Đăng nhập thất bại: %s" % e}
    finally:
        lk.release()
    _set_online(did, bool(res.get("ok")), res.get("msg", ""))
    return jsonify(res)


# ------------------------------------------------------------------ recordings API
CDR_FIELDS = ["AutoID", "RecFilePath", "RecType", "RecChannel", "RingTime",
              "RecTime", "TalkTime", "FileSize", "PhoneNumber", "SystemID", "SystemName"]

@app.route("/api/devices/<int:did>/calllog", methods=["POST"])
def api_calllog(did):
    """Pull the device's call log (CDR) for a date range, live from the device."""
    import datetime
    require_device(did)
    from artech import db_downloader
    d = db.get_device(did)
    if not d:
        return jsonify({"error": "not found"}), 404
    body = request.get_json(force=True)
    try:
        date_from = datetime.datetime.strptime(body["from"], "%Y-%m-%d").date()
        date_to = datetime.datetime.strptime(body["to"], "%Y-%m-%d").date()
    except Exception:
        return jsonify({"error": "from/to phai dang YYYY-MM-DD"}), 400
    lk = _dev_lock(did)
    if not lk.acquire(blocking=False):
        return jsonify({"error": "Thiết bị đang bận (có lệnh khác đang chạy). Thử lại sau.", "busy": True}), 409
    try:
        sess = sessions.get(did)
        with sess.lock:
            rows, err = db_downloader.fetch_calllog(d, date_from, date_to, log=log, sess=sess)
        _set_online(did, sess.is_open(), "Online" if sess.is_open() else (err or ""))
    finally:
        lk.release()
    if err:
        return jsonify({"error": err}), 502
    items = []
    for r in rows:
        path = r.get("RecFilePath") or ""
        name = path.replace("/", "\\").rsplit("\\", 1)[-1]
        meta = protocol.parse_recording_name(name)
        ex = db.c.execute("SELECT id FROM recordings WHERE device_id=? AND remote_path=?",
                          (did, path)).fetchone()
        items.append({
            **meta,
            "filename": name,
            "filesize": int(r.get("FileSize", 0) or 0),
            "rec_time": int(r.get("RecTime", 0) or 0),
            "downloadable": name.lower().endswith(".wav") and int(r.get("FileSize", 0) or 0) > 0,
            "downloaded": bool(ex),
            "rec_id": ex[0] if ex else None,
            "cdr": {k: r.get(k) for k in CDR_FIELDS},
        })
    items.sort(key=lambda x: x.get("call_ts", 0), reverse=True)
    return jsonify({"total": len(items), "items": items})

@app.route("/api/devices/<int:did>/fetch", methods=["POST"])
def api_fetch_one(did):
    """Download one recording (by its CDR row) on demand; store + return rec_id."""
    require_device(did)
    from artech import db_downloader
    d = db.get_device(did)
    if not d:
        return jsonify({"error": "not found"}), 404
    cdr = request.get_json(force=True).get("cdr") or {}
    if not cdr.get("RecFilePath"):
        return jsonify({"error": "thieu RecFilePath"}), 400
    lk = _dev_lock(did)
    if not lk.acquire(blocking=False):
        return jsonify({"ok": False, "busy": True, "error": "Thiết bị đang bận. Thử lại sau."}), 409
    try:
        sess = sessions.get(did)
        with sess.lock:
            rid, err = db_downloader.fetch_one(db, d, cdr, REC_ROOT, log=log, sess=sess)
        _set_online(did, sess.is_open(), "Online" if sess.is_open() else (err or ""))
    finally:
        lk.release()
    if err:
        return jsonify({"ok": False, "error": err}), 502
    return jsonify({"ok": True, "rec_id": rid})

@app.route("/api/recordings")
def api_recordings():
    import datetime
    did = request.args.get("device", type=int)
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, request.args.get("page_size", 50, type=int))
    df = request.args.get("from")   # YYYY-MM-DD (call date, inclusive)
    dt = request.args.get("to")     # YYYY-MM-DD (call date, inclusive)
    ts_from = ts_to = None
    try:
        if df:
            ts_from = int(datetime.datetime.strptime(df, "%Y-%m-%d").timestamp())
        if dt:
            ts_to = int((datetime.datetime.strptime(dt, "%Y-%m-%d") + datetime.timedelta(days=1)).timestamp())
    except Exception:
        pass
    u = current_user()
    allowed = None
    if not (u.get("is_admin") or u.get("all_devices")):
        allowed = db.user_device_ids(u["id"])
    if did is not None:
        require_device(did)
    total = db.count_recordings_filtered(did, ts_from, ts_to, allowed)
    recs = db.list_recordings(did, page_size, (page - 1) * page_size, ts_from, ts_to, allowed)
    for r in recs:
        r.update(protocol.parse_recording_name(r["filename"]))
    return jsonify({"total": total, "page": page, "page_size": page_size,
                    "pages": (total + page_size - 1) // page_size, "items": recs})

@app.route("/api/recordings/<int:rid>/play")
def api_play(rid):
    """Transcode ADPCM->PCM WAV on the fly so any browser can play it."""
    r = db.get_recording(rid)
    if not r or not os.path.exists(r["path"]):
        abort(404)
    require_device(r["device_id"])
    raw = open(r["path"], "rb").read()
    try:
        ch, sr, pcm = protocol.ima_adpcm_to_pcm16(raw)
        wav = protocol.pcm16_to_wav(ch, sr, pcm)
    except Exception:
        wav = raw  # fall back to original
    return Response(wav, mimetype="audio/wav")

@app.route("/api/recordings/<int:rid>/download")
def api_rec_download(rid):
    r = db.get_recording(rid)
    if not r or not os.path.exists(r["path"]):
        abort(404)
    require_device(r["device_id"])
    return send_file(r["path"], as_attachment=True, download_name=r["filename"])


# ------------------------------------------------------------------ logs + update
@app.route("/api/logs")
def api_logs():
    return jsonify(_log_lines[-200:])

@app.route("/api/conn-events")
def api_conn_events():
    """Lịch sử mất/khôi phục kết nối, đã lọc theo quyền thiết bị của người dùng."""
    u = current_user()
    out = [e for e in _conn_events_list() if db.user_can_access(u, e["did"])]
    return jsonify(out[:60])

ZIP_URL = GITHUB_REPO + "/archive/refs/heads/main.zip"

def _update_via_git():
    out = subprocess.check_output(["git", "-C", BASE, "pull", "--ff-only"],
                                  stderr=subprocess.STDOUT, timeout=60).decode("utf-8", "ignore")
    return "git pull:\n" + out

def _https_get(url, dest):
    """Download url to dest, tolerating corporate TLS interception / missing CA bundle."""
    import urllib.request, ssl
    # 1) try with certifi's CA bundle if available
    try:
        import certifi
        ctx = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(url, context=ctx, timeout=60) as r, open(dest, "wb") as f:
            f.write(r.read())
        return
    except Exception:
        pass
    # 2) try the system default
    try:
        with urllib.request.urlopen(url, timeout=60) as r, open(dest, "wb") as f:
            f.write(r.read())
        return
    except Exception as e:
        log("update: TLS verify that bai (%s) - thu che do khong xac thuc" % e)
    # 3) last resort: unverified (internal tool, GitHub source)
    ctx = ssl._create_unverified_context()
    with urllib.request.urlopen(url, context=ctx, timeout=60) as r, open(dest, "wb") as f:
        f.write(r.read())


def _update_via_zip():
    """Download repo zip from GitHub and overwrite code files (keep data/, recordings/)."""
    import zipfile, tempfile, shutil
    log("update: tai zip tu %s" % ZIP_URL)
    tmp = tempfile.mkdtemp()
    zp = os.path.join(tmp, "repo.zip")
    _https_get(ZIP_URL, zp)
    with zipfile.ZipFile(zp) as z:
        z.extractall(tmp)
    # find extracted root (ArtechCMS-main)
    root = next(os.path.join(tmp, d) for d in os.listdir(tmp)
                if os.path.isdir(os.path.join(tmp, d)) and d.lower().startswith("artechcms"))
    copied = 0
    for dirpath, _, files in os.walk(root):
        rel = os.path.relpath(dirpath, root)
        if rel.startswith("data") or rel.startswith("recordings") or ".git" in rel:
            continue
        for f in files:
            dst = os.path.join(BASE, rel, f) if rel != "." else os.path.join(BASE, f)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(os.path.join(dirpath, f), dst)
            copied += 1
    shutil.rmtree(tmp, ignore_errors=True)
    return "Da tai ban moi tu GitHub (%d file). Khoi dong lai..." % copied

@app.route("/api/update", methods=["POST"])
@admin_required
def api_update():
    """Update from GitHub: git pull if it's a git clone, else download the zip."""
    is_git = os.path.isdir(os.path.join(BASE, ".git"))
    has_git = False
    try:
        subprocess.check_output(["git", "--version"], stderr=subprocess.STDOUT, timeout=10)
        has_git = True
    except Exception:
        has_git = False
    try:
        if is_git and has_git:
            out = _update_via_git()
        else:
            reason = "khong phai git repo" if not is_git else "khong co git"
            log("update: %s -> dung zip" % reason)
            out = _update_via_zip()
        try:   # cài thư viện mới (nếu requirements.txt đổi), không chặn update nếu lỗi
            pip = subprocess.run([sys.executable, "-m", "pip", "install", "-r", os.path.join(BASE, "requirements.txt")],
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=600)
            out += "\npip: %s" % ("OK" if pip.returncode == 0 else "loi (xem log)")
            if pip.returncode != 0:
                log("update pip loi: %s" % pip.stdout.decode("utf-8", "ignore")[-500:])
        except Exception as e:
            log("update pip loi: %s" % e)
        log("update OK")
        threading.Timer(1.0, lambda: os._exit(3)).start()  # launcher restarts
        return jsonify({"ok": True, "output": out})
    except Exception as e:
        log("update LOI: %s" % e)
        return jsonify({"ok": False, "output": "Loi update: %s" % e}), 500


# ------------------------------------------------------------------ HTTPS
_TLS = {"on": False}

@app.route("/ca.crt")
def ca_cert_download():
    """Chứng chỉ CA nội bộ để cài vào Trusted Root (công khai, không chứa khóa)."""
    p = tls.ca_path(DATA_DIR)
    if not p:
        return "Chua co CA noi bo (dang dung chung chi rieng hoac HTTPS tat).", 404
    return send_file(p, mimetype="application/x-x509-ca-cert", as_attachment=True, download_name="ArtechCMS-CA.crt")

@app.route("/api/tls")
@login_required
def api_tls():
    names, ips = tls.local_names()
    return jsonify({"https": _TLS["on"], "ca": bool(tls.ca_path(DATA_DIR)),
                    "custom": os.path.exists(os.path.join(DATA_DIR, "ssl", "custom")),
                    "names": names, "ips": ips})


def main():
    port = int(db.get_setting("port", os.environ.get("ARTECHCMS_PORT", "8787")))
    threading.Thread(target=scheduler_loop, daemon=True).start()
    ssl_ctx = None
    if os.environ.get("ARTECHCMS_HTTPS", "1") != "0":
        ssl_ctx = tls.ensure(DATA_DIR, log=log)
        if not ssl_ctx:
            log("[https] KHONG bat duoc HTTPS -> tam chay HTTP")
    if ssl_ctx:
        _TLS["on"] = True
        app.config.update(SESSION_COOKIE_SECURE=True, SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax")
        log("ArtechCMS on https://0.0.0.0:%d" % port)
        app.run(host="0.0.0.0", port=port, threaded=True, ssl_context=ssl_ctx)
    else:
        log("ArtechCMS on http://0.0.0.0:%d" % port)
        app.run(host="0.0.0.0", port=port, threaded=True)


if __name__ == "__main__":
    main()
