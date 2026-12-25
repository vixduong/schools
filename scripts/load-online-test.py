"""Two hundred students start one online test in the same two seconds, save every few seconds for a
minute and hand in in its last five. Prints what each kind of request took and checks in the
database that nothing saved was lost. How to run it: backend/README.md. It makes a School of its
own in the database of DB_PORT, and signs its students in there: sign-in is rate limited."""

import argparse
import http.client
import json
import os
import random
import resource
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter, defaultdict
from datetime import timedelta
from pathlib import Path

if os.environ.get("DB_PORT", "") in ("", "5432"):  # libpq takes an empty one for 5432
    sys.exit("DB_PORT must name a throwaway database, not 5432 (backend/README.md)")
# As in production, whatever .env says; this process writes the School as the tables' owner.
os.environ.update(DJANGO_DEBUG="0", SECURE_COOKIES="true", TRUST_PROXY_HTTPS="true")
os.environ.update(DB_ROLE="owner", DJANGO_SETTINGS_MODULE="config.settings")
BACKEND = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND))

import django  # noqa: E402

django.setup()

import psycopg  # noqa: E402
from django.conf import settings  # noqa: E402
from django.contrib.auth import BACKEND_SESSION_KEY, HASH_SESSION_KEY, SESSION_KEY  # noqa: E402
from django.contrib.sessions.backends.db import SessionStore  # noqa: E402
from django.db import connection  # noqa: E402

from accounts.models import Account, Membership, RoleAssignment  # noqa: E402
from online_tests.attempts import latest_answers  # noqa: E402
from online_tests.models import (  # noqa: E402
    Attempt,
    AttemptAnswer,
    ItemMark,
    OnlineTest,
    Question,
    QuestionVersion,
)
from online_tests.tests.conftest import (  # noqa: E402
    DAY,
    KINDS,
    TODAY,
    add_item,
    assign,
    give,
    step,
    text_document,
)
from schools.models import Student, Term  # noqa: E402
from schools.tests.factories import make_class, make_student, make_subject, make_year  # noqa: E402
from tenancy.models import School  # noqa: E402
from tenancy.rls import school_scope  # noqa: E402
from testing import enroll  # noqa: E402

PORT = 8040
QUESTIONS = 20
LEAD = 20  # seconds until the window opens: the list is read meanwhile, and warms the workers
LENGTH = 60  # of the test and of its window, so everyone has the same deadline
PATIENCE = 15  # as the page's (frontend/src/lib/attempts.ts, LIMIT); a saving has its own
CSRF = "a" * 32
ANSWERS = {
    "single_choice": lambda rng, ids: rng.choice(ids),
    "true_false": lambda rng, ids: {pk: rng.random() < 0.5 for pk in ids},
    "short_answer": lambda rng, ids: f"{rng.randrange(1000)},5 mol",
    "written": lambda rng, ids: f"Bài làm {rng.random()}: " + "axit làm quỳ tím hoá đỏ. " * 40,
}


def account(name):
    made = Account(email=f"{name}@load.example.com", display_name=name)
    made.set_unusable_password()
    made.save()
    return made


def seed(count):
    """A new School whose test opens in `LEAD` seconds: (school, test, when it opens by
    `time.monotonic`, a session of each student)."""
    school = School.objects.create(name="Load", subdomain=f"load-{time.time_ns()}")
    sub = school.subdomain
    accounts = [account(f"{sub}-{n}") for n in range(count)]
    teacher = account(f"{sub}-teacher")
    with school_scope(school.pk):
        year = make_year(school)
        term = Term.objects.create(
            school=school,
            school_year=year,
            name="HK I",
            starts_on=TODAY - 30 * DAY,
            ends_on=TODAY + 60 * DAY,
        )
        subject = make_subject(school, "CHEM")
        author = Membership.objects.create(school=school, account=teacher)
        classes = [make_class(school, year, f"7.{n}") for n in range(-(-count // 40))]
        for klass in classes:
            role = RoleAssignment.Role.SUBJECT_TEACHER
            assign(school, author, role, subject=subject, school_class=klass)
        for n, one in enumerate(accounts):
            member = Membership.objects.create(school=school, account=one)
            pupil = make_student(school, f"Học sinh {n}")
            enroll(school, pupil, classes[n // 40])
            Student.objects.filter(pk=pupil.pk).update(membership=member)
        test = OnlineTest.objects.create(
            school=school,
            title="Kiểm tra",
            subject=subject,
            grade_number=7,
            term=term,
            kind="regular",
            author=author,
            minutes=LENGTH // 60,
            shuffle_questions=True,
            shuffle_options=True,
        )
        for position in range(1, QUESTIONS + 1):
            kind = list(KINDS)[position % len(KINDS)]
            question = Question.objects.create(
                school=school, subject=subject, author=author, grade_number=7
            )
            version = QuestionVersion.objects.create(
                school=school,
                question=question,
                number=1,
                kind=kind,
                difficulty="know",
                content=text_document(f"Câu {position}: chất nào làm quỳ tím hoá đỏ? " * 4),
                made_by=author,
                **KINDS[kind],
            )
            add_item(test, version, position)
        sessions = []
        for one in accounts:
            session = SessionStore()
            session[SESSION_KEY] = str(one.pk)
            session[BACKEND_SESSION_KEY] = "django.contrib.auth.backends.ModelBackend"
            session[HASH_SESSION_KEY] = one.get_session_auth_hash()
            session["school_id"] = school.pk
            session.save()
            sessions.append(session.session_key)
        with connection.cursor() as cursor:  # the database's clock holds the window
            cursor.execute("SELECT clock_timestamp()")
            opens, opens_at = time.monotonic(), cursor.fetchone()[0] + timedelta(seconds=LEAD)
        for klass in classes:
            give(test, klass, opens_at, opens_at + timedelta(seconds=LENGTH))
        step(test, "published", author)
    return school, test, opens + LEAD, sessions


class Pupil(threading.Thread):
    """What the page sends (frontend/src/lib/attempts.ts), on a new connection each time."""

    def __init__(self, number, host, session, test, opens, took):
        super().__init__(daemon=True)
        self.rng = random.Random(number)
        self.twice = number % 10 == 0  # a double press of the start
        self.host, self.session, self.test, self.opens = host, session, test, opens
        self.took = took  # (kind, outcome, seconds until the answer) of every request
        self.attempt, self.taken, self.refused = None, {}, 0  # taken: {(item, seq): answer}

    def call(self, kind, method, path, body=None, due=None):
        """The reply. Sent again until there is one: a saving as the page does it, the others a
        second later, as if the student pressed again. Timed from when it was first `due`, so that
        failures and waiting for the one before count."""
        sent = None if body is None else json.dumps(body)
        first = due = due or time.monotonic()
        while time.monotonic() < self.opens + LENGTH + 30:
            time.sleep(max(0, due - time.monotonic()))
            patience, pause = PATIENCE, 1
            if kind == "save":
                left = max(0, self.opens + LENGTH - time.monotonic())
                patience, pause = min(8 + len(sent) / 5000, left + 2.5), 3 if left else 1
            line = http.client.HTTPConnection("127.0.0.1", PORT, timeout=patience)
            try:
                headers = {
                    "Host": self.host,
                    "Origin": f"https://{self.host}",
                    "X-Forwarded-Proto": "https",
                    "Cookie": f"{settings.SESSION_COOKIE_NAME}={self.session};"
                    f" {settings.CSRF_COOKIE_NAME}={CSRF}",
                    "X-CSRFToken": CSRF,
                    "Content-Type": "application/json",
                }
                line.request(method, f"/api/online-tests/{path}", sent, headers)
                reply = line.getresponse()
                said, outcome = reply.read(), reply.status
            except (OSError, http.client.HTTPException) as error:
                outcome = type(error).__name__
            finally:
                line.close()
            self.took.append((kind, outcome, time.monotonic() - first))
            if outcome in (200, 201):
                return json.loads(said)
            due = time.monotonic() + pause
        raise TimeoutError(f"{kind}: no answer until 30 s after the deadline")

    def start_attempt(self, due):
        return self.call("start", "POST", f"my-tests/{self.test}/attempts/", {}, due)

    def run(self):
        rng, opens = self.rng, self.opens
        self.call("list", "GET", "my-tests/", due=opens - rng.uniform(2, 12))
        due = opens + rng.uniform(0, 2)
        if self.twice:
            threading.Thread(target=self.start_attempt, args=[due], daemon=True).start()
        pk = self.start_attempt(due)["id"]
        self.call("list", "GET", "my-tests/")
        items = self.call("read", "GET", f"my-attempts/{pk}/")["items"]
        self.attempt = pk
        last = opens + LENGTH - rng.uniform(0, 5)
        seqs = dict.fromkeys([item["id"] for item in items], 0)
        waiting, due = list(items), time.monotonic() + rng.uniform(3, 5)
        while due < last:
            changed, waiting = waiting[:2], waiting[2:]
            self.save(pk, changed or rng.sample(items, 2), seqs, due)
            due += rng.uniform(3, 5)
        self.save(pk, waiting or rng.sample(items, 2), seqs, last)
        self.call("hand in", "POST", f"my-attempts/{pk}/submit/", {"unanswered_ok": False})
        self.call("list", "GET", "my-tests/")

    def save(self, pk, items, seqs, due):
        rows = [
            {
                "item": item["id"],
                "answer": ANSWERS[item["kind"]](self.rng, [o["id"] for o in item["options"]]),
                "seq": seqs[item["id"]] + 1,
                "base": seqs[item["id"]],
            }
            for item in items
        ]
        said = self.call("save", "PUT", f"my-attempts/{pk}/answers/", {"answers": rows}, due)
        taken = {row["item"] for row in said["answers"] if row["taken"]}
        self.refused += len(rows) - len(taken)
        for row in rows:
            seqs[row["item"]] = row["seq"]
            if row["item"] in taken:
                self.taken[row["item"], row["seq"]] = row["answer"]


def watch(most, stop):
    """The most connections of the app at once, how many worked and how many waited for a lock."""
    db = settings.DATABASES["default"]
    with psycopg.connect(
        host=db["HOST"],
        port=db["PORT"],
        dbname=db["NAME"],
        user=settings.APP_DB_USER,
        password=settings.APP_DB_PASSWORD,
        autocommit=True,
    ) as own:
        while not stop.wait(0.2):
            row = own.execute(
                "SELECT count(*), count(*) FILTER (WHERE state = 'active'),"
                " count(*) FILTER (WHERE wait_event_type = 'Lock') FROM pg_stat_activity"
                " WHERE usename = current_user AND pid <> pg_backend_pid()"
            ).fetchone()
            for name, value in zip(("open", "active", "waiting for a lock"), row, strict=True):
                most[name] = max(most[name], value)
            most["load average"] = max(most["load average"], round(os.getloadavg()[0], 1))


def table(title, times):
    print(f"\n{title:<52}{'count':>6}{'p50':>8}{'p95':>8}{'p99':>8}{'max':>8}  ms")
    for name, seconds in sorted(times.items()):
        seconds.sort()
        shown = [seconds[min(len(seconds) - 1, int(len(seconds) * p))] for p in (0.5, 0.95, 0.99)]
        cells = "".join(f"{1000 * value:8.0f}" for value in (*shown, seconds[-1]))
        print(f"{name:<52}{len(seconds):>6}{cells}")


def problems(school, test, pupils):
    """What the database does not have as it should, in words."""
    found = []
    with school_scope(school.pk):
        attempts = list(Attempt.objects.filter(test=test))
        ended = Counter((a.status, a.submitted_by) for a in attempts)
        stored = {
            (row.attempt_id, row.item_id, row.seq): row.answer
            for row in AttemptAnswer.objects.filter(attempt__test=test)
        }
        items = list(test.onlinetestitem_set.values_list("pk", "question_version__kind"))
        counting = latest_answers([a.pk for a in attempts], [pk for pk, _ in items])
        marks = ItemMark.objects.filter(attempt__test=test).count()
    taken = {(p.attempt, *key): answer for p in pupils for key, answer in p.taken.items()}
    lost = sum(key not in stored or stored[key] != answer for key, answer in taken.items())
    newest = {}
    for attempt, item, seq in sorted(taken):
        newest[attempt, item] = seq
    older = sum(key not in counting or counting[key].seq != seq for key, seq in newest.items())
    print(f"\nattempts {len(attempts)}, ended {dict(ended)}, marks {marks}")
    print(f"answers told as taken {len(taken)}, stored {len(stored)}")
    objective = sum(kind != "written" for _, kind in items)
    for said, number in {
        "students without exactly one attempt": abs(len(pupils) - len(attempts))
        + len(attempts)
        - len({a.student_id for a in attempts}),
        "attempts not handed in by their student": len(attempts) - ended["submitted", "student"],
        "answers told as taken and not stored as sent": lost,
        "questions where an older answer counts": older,
        "answers not taken": sum(p.refused for p in pupils),
        "questions without an answer": len(pupils) * len(items) - len(newest),
        "marks missing": len(pupils) * objective - marks,
    }.items():
        if number:
            found.append(f"{number} {said}")
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--students", type=int, default=200)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)  # 1: Gunicorn's sync worker
    asked = parser.parse_args()
    base = settings.DATABASES["default"]
    print(f"database: {base['HOST']}, port {base['PORT']}, {base['NAME']}", flush=True)
    if School.objects.exclude(subdomain__startswith="load-").exists():
        sys.exit("This database has a School that is not of a load test: nothing written")
    took, most, stop = [], Counter(), threading.Event()
    size = ["--workers", str(asked.workers), "--threads", str(asked.threads)]
    print(f"{asked.students} students, gunicorn {' '.join(size)}, {os.cpu_count()} processors")
    print("load average before:", round(os.getloadavg()[0], 1))
    with tempfile.TemporaryFile("w+") as log:
        server = subprocess.Popen(
            [sys.executable, "-m", "gunicorn", "config.wsgi", "-b", f"127.0.0.1:{PORT}", *size],
            cwd=BACKEND,
            env={**os.environ, "DB_ROLE": "app"},
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            school, test, opens, sessions = seed(asked.students)
            host = f"{school.subdomain}.{settings.BASE_DOMAIN}"
            pupils = [
                Pupil(n, host, session, test.pk, opens, took) for n, session in enumerate(sessions)
            ]
            threading.Thread(target=watch, args=[most, stop], daemon=True).start()
            for pupil in pupils:
                pupil.start()
            for pupil in pupils:
                pupil.join()
        finally:
            stop.set()
            server.terminate()
            server.wait()
            spent = resource.getrusage(resource.RUSAGE_CHILDREN)
            log.seek(0)
            lines = log.read().splitlines()
    outcomes, inside, errors = defaultdict(list), defaultdict(list), Counter()
    for kind, outcome, seconds in took:
        if outcome in (200, 201):
            outcomes[kind].append(seconds)
        else:
            errors[kind, outcome] += 1
    for line in lines:
        if '"schools.request"' in line:
            said = json.loads(line)
            inside[f"{said['method']} {said['route']}"].append(said["duration_ms"] / 1000)
        elif not line.startswith("["):  # not Gunicorn's own
            print(line)
    table("as the student waits", outcomes)
    table("of it, inside Django", inside)
    answered = sum(map(len, inside.values()))
    used = 1000 * (spent.ru_utime + spent.ru_stime) / max(answered, 1)
    print(f"\nprocessor time of the server: {used:.0f} ms a request, without the database's")
    print("errors:", dict(errors) or "none", "\ndatabase connections, at most:", dict(most))
    found = problems(school, test, pupils)
    print("\n" + ("WRONG: " + "; ".join(found) if found else "nothing lost, one attempt each"))
    sys.exit(bool(found))


if __name__ == "__main__":
    main()
