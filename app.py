"""
Exam Portal - Python (Flask) server
AI: Groq (gpt-oss-120b)  |  Data: Upstash Redis (REST)
THIS SYSTEM IS DESIGNED BY WAIZ JAMAL ASHRAF
"""
import os, io, re, json, time, random, hashlib
from functools import wraps

import requests
from dotenv import load_dotenv
from flask import Flask, request, jsonify, session, send_from_directory, redirect, send_file
from werkzeug.exceptions import HTTPException
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

load_dotenv()
BASE = os.path.dirname(os.path.abspath(__file__))
PAGES = os.path.join(BASE, "pages")

REDIS_URL = os.getenv("UPSTASH_REDIS_REST_URL", "").rstrip("/")
REDIS_TOKEN = os.getenv("UPSTASH_REDIS_REST_TOKEN", "")
GROQ_KEY = os.getenv("GROQ_API_KEY", "")
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@gmail.com")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin")
TZ_HOURS = float(os.getenv("TZ_OFFSET_HOURS", "5"))
GRACE = 90          # seconds of network grace after a student's time ends
AI_PER_REQUEST = 5  # max AI gradings done while loading results (avoids timeouts)

app = Flask(__name__, static_folder=os.path.join(BASE, "static"), static_url_path="/static")
app.secret_key = os.getenv("SECRET_KEY", "change-this-secret")
app.url_map.strict_slashes = False
app.config.update(SESSION_COOKIE_SAMESITE="Lax", PERMANENT_SESSION_LIFETIME=60 * 60 * 12)


# ----------------------------------------------------------------- helpers
def now():
    return time.time()


def norm(code):
    return re.sub(r"\s+", "", str(code or "")).upper()


def fmt_time(ts):
    return time.strftime("%d-%b-%Y %I:%M %p", time.gmtime(ts + TZ_HOURS * 3600)) if ts else ""


def err(msg, code=400, **extra):
    return jsonify(error=msg, **extra), code


# ----------------------------------------------------------------- Upstash Redis (REST)
def _rheaders():
    return {"Authorization": f"Bearer {REDIS_TOKEN}"}


def redis(*cmd):
    r = requests.post(REDIS_URL, headers=_rheaders(), json=[str(c) for c in cmd], timeout=15)
    data = r.json()
    if isinstance(data, dict) and data.get("error"):
        raise RuntimeError(f"Redis: {data['error']}")
    return data.get("result")


def pipeline(cmds):
    if not cmds:
        return []
    r = requests.post(REDIS_URL + "/pipeline", headers=_rheaders(),
                      json=[[str(x) for x in c] for c in cmds], timeout=20)
    return [x.get("result") for x in r.json()]


def jget(key):
    v = redis("GET", key)
    return json.loads(v) if v else None


def hget(key, field):
    v = redis("HGET", key, field)
    return json.loads(v) if v else None


def hset(key, field, obj):
    redis("HSET", key, field, json.dumps(obj))


def hgetall(key):
    arr = redis("HGETALL", key) or []
    return {arr[i]: json.loads(arr[i + 1]) for i in range(0, len(arr), 2)}


# ----------------------------------------------------------------- Groq AI
def parse_json(text):
    text = re.sub(r"```(?:json)?", "", text or "").strip()
    try:
        return json.loads(text)
    except Exception:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            return json.loads(m.group(0))
        raise RuntimeError("AI did not return valid JSON")


def format_js(code):
    """Break one-line JS into one statement per line, braces on their own line, 4-space indent."""
    code = (code or "").strip()
    if not code or "\n" in code or "//" in code:
        return code
    out, line, ind, paren, q, i = [], "", 0, 0, None, 0

    def push():
        nonlocal line
        if line.strip():
            out.append("    " * ind + line.strip())
        line = ""

    while i < len(code):
        ch = code[i]
        if q:
            line += ch
            if ch == "\\" and i + 1 < len(code):
                line += code[i + 1]; i += 2; continue
            if ch == q:
                q = None
        elif ch in "'\"`":
            q = ch; line += ch
        elif ch in "([":
            paren += 1; line += ch
        elif ch in ")]":
            paren -= 1; line += ch
        elif ch == "{" and paren == 0:
            push(); out.append("    " * ind + "{"); ind += 1
        elif ch == "}" and paren == 0:
            push(); ind = max(0, ind - 1)
            j, tail = i + 1, ""
            while j < len(code) and code[j] in " ;,":
                tail += code[j].strip(); j += 1
            out.append("    " * ind + "}" + tail); i = j; continue
        elif ch == ";" and paren == 0:
            line += ";"; push()
        else:
            line += ch
        i += 1
    push()
    return "\n".join(out)


def format_question(text):
    return re.sub(r"```([a-z]*)\n?([\s\S]*?)```",
                  lambda m: "```js\n" + format_js(m.group(2)) + "\n```", text or "")


STYLE = """CODE STYLE (follow exactly, this is how the students were taught):
- Declare variables with var.
- Show output ONLY with document.write() or alert(). NEVER use console.log.
- Input with prompt(), convert with Number(), DOM output with document.getElementById("output").innerHTML.
- One statement per line. Opening { and closing } each on their own line. 4-space indent inside blocks.
- Example:
var score = 85;
if (score >= 60)
{
    document.write("Pass");
}
else
{
    document.write("Fail");
}
- Inside JSON strings write line breaks as \\n so every statement stays on its own line."""


def groq(messages, temperature=0.4, max_tokens=8000):
    body = {"model": GROQ_MODEL, "messages": messages, "temperature": temperature,
            "max_completion_tokens": max_tokens, "response_format": {"type": "json_object"}}
    url = "https://api.groq.com/openai/v1/chat/completions"
    hdr = {"Authorization": f"Bearer {GROQ_KEY}", "Content-Type": "application/json"}
    r = requests.post(url, headers=hdr, json=body, timeout=120)
    if r.status_code == 400:  # retry without JSON mode if the model rejects it
        body.pop("response_format", None)
        r = requests.post(url, headers=hdr, json=body, timeout=120)
    if r.status_code != 200:
        raise RuntimeError(f"Groq {r.status_code}: {r.text[:200]}")
    return parse_json(r.json()["choices"][0]["message"].get("content") or "")


# ----------------------------------------------------------------- auth
def admin_required(f):
    @wraps(f)
    def wrap(*a, **k):
        if not session.get("admin"):
            return err("Please sign in as admin.", 401)
        return f(*a, **k)
    return wrap


def student_required(f):
    @wraps(f)
    def wrap(*a, **k):
        if not session.get("student"):
            return err("Please sign in first.", 401)
        return f(*a, **k)
    return wrap


# ----------------------------------------------------------------- grading
def has_code(ans):
    if not isinstance(ans, dict):
        return bool(str(ans or "").strip())
    js = re.sub(r"//.*|/\*[\s\S]*?\*/", "", ans.get("js") or "").strip()
    html = re.sub(r"<!--[\s\S]*?-->", "", ans.get("html") or "")
    html = html.replace('<div id="output"></div>', "").strip()
    return bool(js or html)


def ai_check(qs, answers):
    items = []
    for q in qs:
        a = answers.get(q["id"]) or {}
        items.append({"id": q["id"], "question": q["question"], "max_marks": q["marks"],
                      "reference": q.get("expected", ""),
                      "student_html": (a.get("html") or "")[:4000],
                      "student_js": (a.get("js") or "")[:6000]})
    prompt = (
        "Check each student's JavaScript answer.\n"
        "RULES:\n"
        "- Judge ONLY the logic: does the code correctly do what the question asks?\n"
        "- IGNORE formatting, indentation, spacing, semicolons, quote style, naming style, var/let/const and comments.\n"
        "- Any output method is fine: document.write(), alert(), innerHTML or console.log().\n"
        "- A different approach from the reference is fine if the logic is correct.\n"
        "- Full marks if the logic is correct, partial marks if partly correct, 0 if wrong, irrelevant or empty.\n"
        "- score must be between 0 and max_marks. feedback = one short sentence for the teacher.\n\n"
        f"ANSWERS:\n{json.dumps(items, ensure_ascii=False)}\n\n"
        'Return ONLY JSON: {"results":[{"id":"q1","score":0,"feedback":"..."}]}'
    )
    out = groq([{"role": "system", "content": "You are a fair, strict JavaScript examiner. Reply with valid JSON only."},
                {"role": "user", "content": prompt}], temperature=0)
    by_id = {str(r.get("id")): r for r in out.get("results", []) if isinstance(r, dict)}
    res = {}
    for q in qs:
        r = by_id.get(q["id"])
        if r is None:
            raise RuntimeError(f"AI skipped {q['id']}")
        score = max(0.0, min(float(r.get("score") or 0), q["marks"]))
        res[q["id"]] = {"score": round(score, 2), "max": q["marks"], "answered": True,
                        "correct": score > 0 and score >= q["marks"] / 2,
                        "feedback": str(r.get("feedback", ""))[:300]}
    return res


def grade_attempt(exam, att):
    qs, answers = exam["questions"], att.get("answers") or {}
    batch_mark = 1 if str(att.get("batch_entered", "")).strip() == exam["batch_code"] else 0
    details, ai_ok = {}, True
    if exam["type"] == "mcq":
        for q in qs:
            a = answers.get(q["id"])
            ok = a == q["answer"]
            details[q["id"]] = {"score": q["marks"] if ok else 0, "max": q["marks"], "correct": ok,
                                "answered": bool(a), "feedback": ""}
    else:
        pending = []
        for q in qs:
            if has_code(answers.get(q["id"])):
                pending.append(q)
            else:
                details[q["id"]] = {"score": 0, "max": q["marks"], "correct": False,
                                    "answered": False, "feedback": "Not answered"}
        if pending:
            try:
                details.update(ai_check(pending, answers))
            except Exception as e:
                ai_ok = False
                for q in pending:
                    details[q["id"]] = {"score": 0, "max": q["marks"], "correct": False, "answered": True,
                                        "feedback": f"AI check pending ({str(e)[:120]})"}
    correct = sum(1 for d in details.values() if d["correct"])
    answered = sum(1 for d in details.values() if d["answered"])
    obtained = round(sum(d["score"] for d in details.values()) + batch_mark, 2)
    total = exam["total_marks"]
    att["result"] = {"batch_mark": batch_mark, "correct": correct, "wrong": len(qs) - correct,
                     "unanswered": len(qs) - answered, "obtained": obtained, "total": total,
                     "percent": round(obtained / total * 100, 1) if total else 0,
                     "passed": obtained >= exam["passing_marks"], "details": details, "ai_ok": ai_ok}
    return att


def finalize(exam, key, att):
    """Auto-submit an attempt whose time is over."""
    grade_attempt(exam, att)
    att["status"] = "submitted"
    att["submitted_at"] = att["ends_at"]
    att["auto_submitted"] = True
    hset(f"attempts:{key}", att["sid"], att)


def finalize_expired(exam, key, atts):
    t, ai_used = now(), 0
    for att in atts.values():
        if att.get("status") == "in_progress" and t > att.get("ends_at", 0) + GRACE:
            if exam["type"] == "qa":
                if ai_used >= AI_PER_REQUEST:
                    continue
                ai_used += 1
            finalize(exam, key, att)


def clean_answers(exam, raw):
    ids = {q["id"] for q in exam["questions"]}
    out = {}
    for k, v in (raw or {}).items() if isinstance(raw, dict) else []:
        if k not in ids:
            continue
        if exam["type"] == "mcq":
            v = str(v or "").upper()[:1]
            if v in ("A", "B", "C", "D"):
                out[k] = v
        elif isinstance(v, dict):
            out[k] = {"js": str(v.get("js") or "")[:20000], "html": str(v.get("html") or "")[:10000]}
    return out


# ----------------------------------------------------------------- pages
def page(name):
    return send_from_directory(PAGES, name)


@app.route("/")
def home():
    return redirect("/User/login")


@app.route("/Admin")
@app.route("/admin")
def admin_root():
    return redirect("/Admin/login")


@app.route("/User")
@app.route("/user")
def user_root():
    return redirect("/User/login")


@app.route("/Admin/login")
@app.route("/admin/login")
def p_admin_login():
    return redirect("/Admin/dashboard") if session.get("admin") else page("admin_login.html")


@app.route("/Admin/dashboard")
@app.route("/admin/dashboard")
def p_admin_dash():
    return page("admin_dashboard.html") if session.get("admin") else redirect("/Admin/login")


@app.route("/User/login")
@app.route("/user/login")
def p_user_login():
    return page("user_login.html")


@app.route("/User/dashboard")
@app.route("/user/dashboard")
def p_user_dash():
    return page("user_dashboard.html") if session.get("student") else redirect("/User/login")


@app.route("/User/exam")
@app.route("/user/exam")
def p_user_exam():
    return page("exam.html") if session.get("student") else redirect("/User/login")


# ----------------------------------------------------------------- admin API
@app.post("/api/admin/login")
def admin_login():
    d = request.get_json(silent=True) or {}
    if str(d.get("email", "")).strip().lower() == ADMIN_EMAIL.lower() and d.get("password") == ADMIN_PASSWORD:
        session.permanent = True
        session["admin"] = True
        return jsonify(ok=True)
    return err("Incorrect email or password.", 401)


@app.post("/api/admin/logout")
def admin_logout():
    session.pop("admin", None)
    return jsonify(ok=True)


@app.post("/api/admin/generate")
@admin_required
def admin_generate():
    d = request.get_json(silent=True) or {}
    topics = str(d.get("topics") or "").strip()[:1000]
    qtype = "qa" if d.get("type") == "qa" else "mcq"
    try:
        count = max(1, min(int(d.get("count", 10)), 40))
    except (TypeError, ValueError):
        count = 10
    if not topics:
        return err("Type the topics you want to research.")

    if qtype == "mcq":
        shape = ('{"plan":"string","questions":[{"topic":"string","question":"string",'
                 '"options":{"A":"string","B":"string","C":"string","D":"string"},"answer":"A"}]}')
        rules = ("- Each question has exactly 4 options (A-D) and exactly one correct answer.\n"
                 "- Mix concept questions with 'what will this code show' questions. Put code inside the question between ```js and ``` fences, one statement per line.\n"
                 "- Spread the correct answer across A, B, C and D.")
    else:
        shape = '{"plan":"string","questions":[{"topic":"string","question":"string","expected":"string"}]}'
        rules = ("- Each question asks the student to WRITE JavaScript for a small, clear task, e.g. "
                 "'Create a variable named city, store your city name in it and show it with document.write'.\n"
                 "- Tasks must run in a browser with plain JavaScript (document.write, alert, prompt, Number, document.getElementById(...).innerHTML). Never ask for console.log.\n"
                 "- For DOM questions tell the student to use the element with id=\"output\" (it already exists in the page).\n"
                 "- 'expected' = ONLY the correct reference code, formatted line by line in the code style below (no explanation text).")
    prompt = (f"Research the following topics and plan a BASIC level exam for beginner JavaScript students.\n"
              f"Topics: {topics}\n\nCreate exactly {count} questions spread evenly across these topics.\n{rules}\n"
              "- Use simple, clear English for beginners.\n"
              f"{STYLE}\n"
              "- 'plan' = 2-4 short lines on how the questions are distributed across the topics.\n\n"
              f"Return ONLY valid JSON in exactly this shape:\n{shape}")
    try:
        out = groq([{"role": "system", "content": "You are an expert JavaScript teacher and exam setter. Reply with valid JSON only."},
                    {"role": "user", "content": prompt}], temperature=0.6)
    except Exception as e:
        return err(f"AI generation failed: {e}", 502)

    qs = []
    for q in (out.get("questions") or [])[:count]:
        if not isinstance(q, dict) or not str(q.get("question", "")).strip():
            continue
        item = {"topic": str(q.get("topic") or "General").strip(), "question": format_question(str(q["question"]).strip())}
        if qtype == "mcq":
            opts = q.get("options") or {}
            if isinstance(opts, list):
                opts = {L: opts[i] if i < len(opts) else "" for i, L in enumerate("ABCD")}
            item["options"] = {L: str(opts.get(L, "")).strip() for L in "ABCD"}
            ans = str(q.get("answer", "A")).strip().upper()[:1]
            item["answer"] = ans if ans in ("A", "B", "C", "D") else "A"
        else:
            item["expected"] = format_js(re.sub(r"```[a-z]*", "", str(q.get("expected", ""))).strip())
        qs.append(item)
    if not qs:
        return err("The AI returned no questions. Try again.", 502)
    return jsonify(plan=str(out.get("plan", "")).strip(), questions=qs)


@app.post("/api/admin/publish")
@admin_required
def admin_publish():
    d = request.get_json(silent=True) or {}
    batch = str(d.get("batch_code", "")).strip()
    key = norm(batch)
    qtype = "qa" if d.get("type") == "qa" else "mcq"
    if not key:
        return err("Enter a batch code.")
    try:
        duration = float(d.get("duration", 0))
        total = float(d.get("total_marks", 0))
        passing = float(d.get("passing_marks", 0))
    except (TypeError, ValueError):
        return err("Duration and marks must be numbers.")
    if duration <= 0:
        return err("Set the time per student.")
    total, passing = max(total, 0), max(passing, 0)

    # Admin's choice is final: no marks / passing checks, empty questions are just skipped
    qs = []
    for q in d.get("questions") or []:
        text = str(q.get("question", "")).strip()
        if not text:
            continue
        try:
            marks = max(round(float(q.get("marks") or 0), 2), 0)
        except (TypeError, ValueError):
            marks = 0
        item = {"id": f"q{len(qs) + 1}", "topic": str(q.get("topic") or "General"), "question": text, "marks": marks}
        if qtype == "mcq":
            item["options"] = {L: str((q.get("options") or {}).get(L, "")).strip() for L in "ABCD"}
            ans = str(q.get("answer", "A")).upper()
            item["answer"] = ans if ans in ("A", "B", "C", "D") else "A"
        else:
            item["expected"] = str(q.get("expected", "")).strip()
        qs.append(item)
    if not qs:
        return err("Add at least one question.")
    if redis("EXISTS", f"exam:{key}") and not d.get("overwrite"):
        return err("An exam already exists for this batch code.", 409, exists=True)

    exam = {"batch_code": batch, "title": str(d.get("title") or "JavaScript Exam").strip()[:120],
            "type": qtype, "duration": duration, "total_marks": total, "passing_marks": passing,
            "questions": qs, "plan": str(d.get("plan") or ""), "created_at": now(), "active": True}
    pipeline([["SET", f"exam:{key}", json.dumps(exam)], ["DEL", f"attempts:{key}"], ["SADD", "exams", key]])
    return jsonify(ok=True)


@app.get("/api/admin/exams")
@admin_required
def admin_exams():
    keys = redis("SMEMBERS", "exams") or []
    res = pipeline([c for k in keys for c in (["GET", f"exam:{k}"], ["HLEN", f"attempts:{k}"])])
    exams = []
    for i, k in enumerate(keys):
        raw = res[2 * i]
        if not raw:
            continue
        e = json.loads(raw)
        exams.append({"key": k, "batch_code": e["batch_code"], "title": e["title"], "type": e["type"],
                      "duration": e["duration"], "total_marks": e["total_marks"],
                      "passing_marks": e["passing_marks"], "questions": len(e["questions"]),
                      "active": e.get("active", True), "created": fmt_time(e["created_at"]),
                      "ts": e["created_at"], "attempts": res[2 * i + 1] or 0})
    exams.sort(key=lambda x: -x["ts"])
    return jsonify(exams=exams)


@app.post("/api/admin/exam/<batch>/toggle")
@admin_required
def admin_toggle(batch):
    key = norm(batch)
    exam = jget(f"exam:{key}")
    if not exam:
        return err("Exam not found.", 404)
    exam["active"] = not exam.get("active", True)
    redis("SET", f"exam:{key}", json.dumps(exam))
    return jsonify(active=exam["active"])


@app.delete("/api/admin/exam/<batch>")
@admin_required
def admin_delete(batch):
    key = norm(batch)
    pipeline([["DEL", f"exam:{key}"], ["DEL", f"attempts:{key}"], ["SREM", "exams", key]])
    return jsonify(ok=True)


@app.get("/api/admin/results/<batch>")
@admin_required
def admin_results(batch):
    key = norm(batch)
    exam = jget(f"exam:{key}")
    if not exam:
        return err("Exam not found.", 404)
    atts = hgetall(f"attempts:{key}")
    finalize_expired(exam, key, atts)
    rows = []
    for a in sorted(atts.values(), key=lambda x: x.get("started_at", 0)):
        rows.append({"sid": a["sid"], "name": a["name"], "faculty": a["faculty"], "timing": a["timing"],
                     "batch_entered": a.get("batch_entered"), "status": a["status"],
                     "started": fmt_time(a.get("started_at")), "submitted": fmt_time(a.get("submitted_at")),
                     "auto": a.get("auto_submitted", False), "tab_switches": a.get("tab_switches", 0),
                     "result": a.get("result"), "answers": a.get("answers", {}), "order": a.get("order", [])})
    return jsonify(exam=exam, attempts=rows)


@app.post("/api/admin/regrade/<batch>")
@admin_required
def admin_regrade(batch):
    key = norm(batch)
    exam = jget(f"exam:{key}")
    if not exam:
        return err("Exam not found.", 404)
    atts = hgetall(f"attempts:{key}")
    pending = [a for a in atts.values() if a.get("status") == "submitted" and not (a.get("result") or {}).get("ai_ok", True)]
    for a in pending[:AI_PER_REQUEST]:
        grade_attempt(exam, a)
        hset(f"attempts:{key}", a["sid"], a)
    return jsonify(done=min(len(pending), AI_PER_REQUEST), remaining=max(0, len(pending) - AI_PER_REQUEST))


@app.get("/api/admin/export/<batch>")
@admin_required
def admin_export(batch):
    key = norm(batch)
    exam = jget(f"exam:{key}")
    if not exam:
        return err("Exam not found.", 404)
    atts = hgetall(f"attempts:{key}")
    finalize_expired(exam, key, atts)
    subs = sorted([a for a in atts.values() if a.get("status") == "submitted" and a.get("result")],
                  key=lambda a: a["name"].lower())

    navy, blue = "0B2A5B", "1D5FD1"
    thin = Side(style="thin", color="C9D6EA")
    box = Border(left=thin, right=thin, top=thin, bottom=thin)
    green, red = PatternFill("solid", fgColor="C6EFCE"), PatternFill("solid", fgColor="FFC7CE")
    headers = ["S.No", "Student Name", "Faculty Name", "Class Timing", "Batch Code Mark", "Correct", "Wrong",
               "Unanswered", "Obtained Marks", "Total Marks", "Percentage", "Result", "Started At",
               "Submitted At", "Tab Switches"]
    n = len(headers)

    wb = Workbook()
    ws = wb.active
    ws.title = "Results"
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=n)
    c = ws.cell(1, 1, f"{exam['title']} - Result Sheet")
    c.font = Font(bold=True, size=16, color="FFFFFF")
    c.fill = PatternFill("solid", fgColor=navy)
    c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 32

    hrs = exam["duration"] / 60
    info = [("Batch Code", exam["batch_code"]),
            ("Faculty Name", ", ".join(sorted({a["faculty"] for a in subs})) or "-"),
            ("Batch Timing", ", ".join(sorted({a["timing"] for a in subs})) or "-"),
            ("Exam Type", "Multiple Choice" if exam["type"] == "mcq" else "Q/A (Coding)"),
            ("Total Marks", exam["total_marks"]), ("Passing Marks", exam["passing_marks"]),
            ("Duration", f"{hrs:g} hour(s)" if hrs >= 1 else f"{exam['duration']:g} minutes"),
            ("Students Appeared", len(subs)),
            ("Passed / Failed", f"{sum(a['result']['passed'] for a in subs)} / {sum(not a['result']['passed'] for a in subs)}")]
    r = 3
    for label, val in info:
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=2)
        ws.merge_cells(start_row=r, start_column=3, end_row=r, end_column=6)
        lc = ws.cell(r, 1, label)
        lc.font = Font(bold=True, color=navy)
        vc = ws.cell(r, 3, val)
        vc.font = Font(bold=True, size=12 if r <= 5 else 11)
        vc.alignment = Alignment(horizontal="left")
        r += 1

    hr = r + 1
    for i, h in enumerate(headers, 1):
        c = ws.cell(hr, i, h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=blue)
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = box
    ws.row_dimensions[hr].height = 32

    for idx, a in enumerate(subs, 1):
        res, row = a["result"], hr + idx
        vals = [idx, a["name"], a["faculty"], a["timing"], res["batch_mark"], res["correct"], res["wrong"],
                res["unanswered"], res["obtained"], res["total"], res["percent"] / 100,
                "PASS" if res["passed"] else "FAIL", fmt_time(a.get("started_at")),
                fmt_time(a.get("submitted_at")) + (" (auto)" if a.get("auto_submitted") else ""),
                a.get("tab_switches", 0)]
        for i, v in enumerate(vals, 1):
            c = ws.cell(row, i, v)
            c.border = box
            c.alignment = Alignment(horizontal="left" if i in (2, 3, 4) else "center", vertical="center")
        ws.cell(row, 2).font = Font(bold=True)
        ws.cell(row, 11).number_format = "0.0%"
        fill, fc = (green, "006100") if res["passed"] else (red, "9C0006")
        for i in (9, 11, 12):
            ws.cell(row, i).fill = fill
            ws.cell(row, i).font = Font(bold=True, color=fc)
    if not subs:
        ws.cell(hr + 1, 1, "No submissions yet.")

    for i, w in enumerate([7, 26, 22, 18, 12, 10, 10, 12, 14, 12, 12, 10, 21, 26, 12], 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = ws.cell(hr + 1, 3)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    name = re.sub(r"[^A-Za-z0-9_-]", "_", exam["batch_code"])
    return send_file(buf, as_attachment=True, download_name=f"Result_{name}.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ----------------------------------------------------------------- student API
def student_id(name, faculty, timing):
    raw = f"{name.strip().lower()}|{faculty.strip().lower()}|{timing.strip().lower()}"
    return hashlib.sha1(raw.encode()).hexdigest()[:16]


@app.post("/api/user/login")
def user_login():
    d = request.get_json(silent=True) or {}
    name, faculty, timing, batch = (str(d.get(k, "")).strip()[:100] for k in ("name", "faculty", "timing", "batch_code"))
    if not all((name, faculty, timing, batch)):
        return err("Fill in all four fields.")
    key = norm(batch)
    exam = jget(f"exam:{key}")
    if not exam:
        return err("No exam found for this batch code. Check the code with your instructor.", 404)
    sid = student_id(name, faculty, timing)
    att = hget(f"attempts:{key}", sid)
    if att and att.get("status") == "submitted":
        return err("You have already submitted this exam.", 403)
    if not exam.get("active", True) and not att:
        return err("This exam is closed.", 403)
    session.permanent = True
    session["student"] = {"sid": sid, "key": key, "name": name, "faculty": faculty, "timing": timing, "batch": batch}
    return jsonify(ok=True)


@app.post("/api/user/logout")
def user_logout():
    session.pop("student", None)
    return jsonify(ok=True)


@app.get("/api/user/me")
@student_required
def user_me():
    s = session["student"]
    exam = jget(f"exam:{s['key']}")
    if not exam:
        session.pop("student", None)
        return err("This exam no longer exists.", 401)
    att = hget(f"attempts:{s['key']}", s["sid"])
    status = att["status"] if att else "not_started"
    if att and status == "in_progress" and now() > att["ends_at"] + GRACE:
        status = "expired"
    return jsonify(name=s["name"], faculty=s["faculty"], timing=s["timing"], batch=s["batch"], status=status,
                   exam={"title": exam["title"], "type": exam["type"], "duration": exam["duration"],
                         "questions": len(exam["questions"]), "total_marks": exam["total_marks"],
                         "active": exam.get("active", True)})


@app.post("/api/user/start")
@student_required
def user_start():
    s = session["student"]
    key = s["key"]
    exam = jget(f"exam:{key}")
    if not exam:
        return err("This exam no longer exists.", 404)
    att, t = hget(f"attempts:{key}", s["sid"]), now()
    if att and att["status"] == "submitted":
        return jsonify(submitted=True, message="You have already submitted this exam.")
    if not att:
        if not exam.get("active", True):
            return err("This exam is closed.", 403)
        order = [q["id"] for q in exam["questions"]]
        random.shuffle(order)
        att = {"sid": s["sid"], "name": s["name"], "faculty": s["faculty"], "timing": s["timing"],
               "batch_entered": s["batch"], "started_at": t, "ends_at": t + exam["duration"] * 60,
               "order": order, "answers": {}, "status": "in_progress", "tab_switches": 0}
        hset(f"attempts:{key}", s["sid"], att)
    elif t > att["ends_at"] + GRACE:
        finalize(exam, key, att)
        return jsonify(expired=True, message="Your time is over. Your exam was submitted automatically.")

    qmap = {q["id"]: q for q in exam["questions"]}
    qs = []
    for qid in att["order"]:
        q = qmap.get(qid)
        if q:
            item = {"id": qid, "topic": q.get("topic", ""), "question": q["question"], "marks": q["marks"]}
            if exam["type"] == "mcq":
                item["options"] = q["options"]
            qs.append(item)
    return jsonify(title=exam["title"], type=exam["type"], name=s["name"], questions=qs,
                   answers=att.get("answers", {}), ends_at=att["ends_at"], server_now=t,
                   tab_switches=att.get("tab_switches", 0))


@app.post("/api/user/save")
@student_required
def user_save():
    s = session["student"]
    exam = jget(f"exam:{s['key']}")
    att = hget(f"attempts:{s['key']}", s["sid"])
    if not exam or not att or att["status"] != "in_progress":
        return err("Exam is not in progress.", 409)
    if now() > att["ends_at"] + GRACE:
        finalize(exam, s["key"], att)
        return err("Time is over.", 409)
    d = request.get_json(silent=True) or {}
    att["answers"] = clean_answers(exam, d.get("answers"))
    att["tab_switches"] = max(att.get("tab_switches", 0), int(d.get("tab_switches") or 0))
    hset(f"attempts:{s['key']}", s["sid"], att)
    return jsonify(ok=True)


@app.post("/api/user/submit")
@student_required
def user_submit():
    s = session["student"]
    exam = jget(f"exam:{s['key']}")
    att = hget(f"attempts:{s['key']}", s["sid"])
    if not exam or not att:
        return err("Exam not found.", 404)
    if att["status"] == "submitted":
        session.pop("student", None)
        return jsonify(ok=True)
    d, t = request.get_json(silent=True) or {}, now()
    if t <= att["ends_at"] + GRACE:  # late answers are ignored, autosaved ones are kept
        att["answers"] = clean_answers(exam, d.get("answers"))
    att["tab_switches"] = max(att.get("tab_switches", 0), int(d.get("tab_switches") or 0))
    grade_attempt(exam, att)
    att["status"] = "submitted"
    att["submitted_at"] = min(t, att["ends_at"])
    att["auto_submitted"] = bool(d.get("auto")) or t > att["ends_at"]
    hset(f"attempts:{s['key']}", s["sid"], att)
    session.pop("student", None)
    return jsonify(ok=True)  # result is never shown to the student


# ----------------------------------------------------------------- errors
@app.errorhandler(Exception)
def on_error(e):
    if isinstance(e, HTTPException):
        return (err(e.description, e.code) if request.path.startswith("/api/") else e)
    app.logger.exception(e)
    return err(f"Server error: {e}", 500)


if __name__ == "__main__":
    print("\n  Admin   : http://127.0.0.1:5000/Admin/login")
    print("  Student : http://127.0.0.1:5000/User/login\n")
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", 5000)), debug=True)
