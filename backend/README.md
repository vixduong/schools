# Backend

Django 5.2 LTS + DRF, Postgres 16 with row-level security (ADR 0001). Run from the repo root:

```
make db-up          # Postgres in Docker; creates .env from .env.example on first use
make backend-dev    # migrate as the owner role, then runserver as the app role
make backend-check  # ruff + pytest (real Postgres; starts it via db-up)
```

- Schools resolve from the host: `a.localhost:8000/api/auth/csrf/` (`BASE_DOMAIN` in `.env`).
- Dev School + Account + Membership (DEV ONLY, refuses unless `DJANGO_DEBUG=1`, runs as the owner role):
  `DB_ROLE=owner uv run python manage.py create_dev_school a admin@a.test [--password dev-password]`,
  then `POST a.localhost:8000/api/auth/login/` with `{"identifier": "admin@a.test", "password": "..."}`.
  It is idempotent and gives the Account an active Membership with a School-wide `school_admin` assignment.
- Dev accounts for every role (DEV ONLY, same guard, owner role): `DB_ROLE=owner uv run python manage.py seed_dev_roles a`.
  It runs `create_dev_school` first, then creates one sign-in per role, all with password `dev-password`, and prints the list:

  | Role | Sign in with | Scope it gets |
  |---|---|---|
  | `school_admin` | `admin@a.test` | whole School |
  | `principal_board` | `board@a.test` | whole School; named as principal, may reopen gradebooks, signs for the principal |
  | `group_leader` | `group@a.test` | subject group Toán |
  | `homeroom_teacher` | `homeroom@a.test` | class 7A |
  | `subject_teacher` | `subject@a.test` | Toán × class 7A |
  | `subject_teacher` | `subject7b@a.test` | Toán × class 7B |
  | `student` | `student@a.test` | enrolled in 7A (own record only) |
  | `guardian` | `0912000001` (phone) | linked to the student above |
  | `guardian` | `0912000002` (phone) | linked to the student above (7A) and a second child in 7B |

  The fixtures are school year (current), Grade 7 (lower secondary), classes 7A and 7B, subject group and subject Toán (`MATH`),
  two students (the one in 7A signs in) and three guardian links. For `/guardian` as `0912000002`: 7B has five morning
  periods every day, today's first four marked present, late, absent excused and absent unexcused and the fifth unmarked
  (7A's first period, Monday to Friday, is marked late); a Toán gradebook per class in the current term (else the last one
  started) has regular 1 and 2 released: 7A scores 8, then 6.5 changed to 7.5 after the release, plus an unreleased 9 in
  regular 3; 7B scores 9 and leaves regular 2 released empty. Idempotent; the guardians' phones are fixed, so they are the
  same Accounts on every run.
  Operator staff have no dev account: they see no School data.
- Auth (ADR 0003), all under `/api/auth/` on a School host: `GET csrf/` (sets the CSRF cookie), `POST login/`,
  `POST logout/`, `GET me/`. Send the CSRF cookie's value as `X-CSRFToken` on every POST. A session is bound to
  the School it was created on, and the default permission is an active Membership in the host's School.
  Rate limiting on login is not built yet.
- Cookies are `__Host-sessionid` / `__Host-csrftoken` with `Secure`, which browsers only accept over https.
  `SECURE_COOKIES` accepts only `1`, `true`, `0`, `false` (any case; unset means true) and anything else
  fails at startup. `false` turns the prefix and `Secure` off for plain-http local dev and is refused
  unless `DJANGO_DEBUG=1`; `.env.example` sets it to `false`.
- The app role cannot create, delete or edit Accounts (only `SELECT` and `UPDATE (password, last_login)`);
  create them as the owner role.
- Two DB roles: `DB_ROLE=owner` (migrations, tests' database setup) and the default `app` (`NOBYPASSRLS`, requests).
  The init script `db/init-roles.sh` runs only on a fresh volume; after changing roles run
  `docker compose down -v` then `make db-up`.
- New tenant table: give it a `school` foreign key and add `enable_tenant_rls("<table>")`
  (`tenancy/rls.py`) to its migration. `test_every_table_with_school_id_has_forced_rls_and_policy` fails otherwise.
- Background work (notice email, paid messages, polling the signing provider of report cards): run `DB_ROLE=app uv run python manage.py db_worker` as a separate deploy process next to the web one (`--batch` runs what is queued and exits). It runs as the app role, and the email provider comes from the `EMAIL_*` and `DEFAULT_FROM_EMAIL` variables (`.env.example`).
- Online tests: run `DB_ROLE=app uv run python manage.py end_attempts` every five minutes from the deploy's scheduler (cron). It ends and marks the attempts whose time is over and nobody has opened since; it is safe to repeat, and exits with an error when one could not be ended.
- Load of an online test (200 students start, save for a minute and hand in together; the last result is in `docs/research/online-test-load.md`): on a throwaway database, from the repository's root, `make DB_PORT=5554 COMPOSE_PROJECT_NAME=load db-up`, `cd backend`, `DB_PORT=5554 DB_ROLE=owner uv run python manage.py migrate`, then `DB_PORT=5554 uv run --with gunicorn python ../scripts/load-online-test.py --workers 4 --threads 4`. It refuses port 5432, an empty port and a database with any School that is not of a load test. It starts the server itself (port 8040), makes a School of its own on each run and exits with an error when an answer, an attempt or a mark is missing. Afterwards `docker compose -p load down -v`: without `-p load` it would delete the development database. Nothing else should run on the machine meanwhile.
- Signing report cards: `SIGNING_PROVIDER` names the provider's class in `report_cards.providers`; unset, every signing endpoint answers 409 `no_provider`. The only provider so far is the tests' fake, which no other settings module can load (`report_cards/signing.py`).
- Paid channels (notices by Zalo or SMS): `CHANNEL_PROVIDER_ZALO` and `CHANNEL_PROVIDER_SMS` name the provider's class in `channels.adapters`, for the web process and the worker alike; unset, nothing is sent and the API answers 409 `no_provider`. The only provider so far is the tests' fake (`channels/providers.py`). A School's price, template and sender's name are the operator's to enter: `DB_ROLE=owner uv run python manage.py set_channel a sms --price 300 --template-id ... --sender-name ... --operator <you>`; its principal board then turns the channel on and sets a monthly limit. The template registered with the provider must say what `channels/sending.py` (`TEXT`) does: the parts of an SMS are counted from it. The worker above sends, from 7:00 to 21:00. Run `DB_ROLE=app uv run python manage.py resume_sends` every five minutes from the same scheduler as `end_attempts`: it queues the next turn of a send whose worker died before it had, and is safe to repeat.
- Report card files (`report_cards/xml.py`, `pdf.py`): built by the worker above and kept in the file storage. The XML is **unverified, not accepted by the Ministry**: `report_cards/schemas/hoc-ba-unverified.xsd` is written by us until the official schema is had.
- PDFs need Pango, a system library that WeasyPrint loads. Debian and Ubuntu: `apt-get install libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0`. macOS: `brew install pango`; if it is still not found, start the worker as `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib DB_ROLE=app .venv/bin/python manage.py db_worker …`: the variable does not get through `uv run`, exported or not. The tests set it themselves. Without Pango the app runs and builds the XML, the PDFs are counted as failed and the worker logs why.
- Tests commit their rows, so each one is followed by a teardown of our own in place of Django's flush (`conftest.py`): it connects as the superuser (`DB_SUPERUSER_PASSWORD`) and deletes them. Accounts are hashed with MD5 there (`config/test_settings.py`). CI runs the tests in three shards (`shard.py`) and fails when together they are not every test once (`scripts/ci-parts.sh`). Why, and what it saved: `docs/research/ci-speed-2026-12.md`.
- The PDF tests also need poppler (`apt-get install poppler-utils`, `brew install poppler`). Without either they are skipped, with the reason in pytest's summary; with `REPORT_CARD_PDF_REQUIRED=1`, as CI sets, they fail instead.
- Exports of lessons and tests (`exports/`): built by a worker of their own, as a build may take minutes and the one above takes only the queue `default`: `DB_ROLE=app uv run python manage.py db_worker --queue-name exports`, a third deploy process beside it (without it exports stay `queued`). It needs Pango as the report cards do and `node` 24 or newer on its `PATH` (it runs the KaTeX in `exports/katex/`; no `node_modules`). Without them an export fails with `unavailable`. Run `DB_ROLE=app uv run python manage.py tend_exports` every five minutes from the same scheduler as `end_attempts`: it ends the builds whose worker died, deletes the files after seven days and the temporary folders (`school-export-*`) that a dead build left, so run it on the machine of that worker with the same `TMPDIR`; it is safe to repeat, and exits with an error when something could not be deleted.
- Word files also need poppler and Pandoc 3.14, the official release and not a distribution's package: `--sandbox` works only with the data files that the release has inside. Debian and Ubuntu: `https://github.com/jgm/pandoc/releases/download/3.14/pandoc-3.14-1-amd64.deb` (or `arm64`), checked against the SHA-256 on the release's page (`.github/workflows/check.yml` has it) and installed with `apt-get install ./pandoc-3.14-1-amd64.deb`. Set `PANDOC_PATH=/usr/bin/pandoc` for the web process and the worker alike; unset or missing, asking for a Word file answers 409 `no_word_export`.
- The Word tests are skipped without Pandoc; with `PANDOC_REQUIRED=1`, as CI sets, they fail instead. Without Pandoc on your machine run them in a container, from the repository's root and with the compose database up: `docker build -t exports-tests -f backend/exports/tests/Dockerfile backend`, then `docker run --rm --network <compose project>_default -v "$PWD":/src exports-tests exports`.
- After an upgrade of KaTeX in `frontend/`, copy `dist/katex.min.js`, `dist/katex.min.css`, `dist/contrib/mhchem.min.js`, `dist/fonts/*.woff2` and `LICENSE` of the package into `exports/katex/`, and the notice at the head of `contrib/mhchem/mhchem.js` into `LICENSE-mhchem.txt` if it changed; tests fail until the versions are the same and `COPIED` in `exports/tests/test_formulas.py` is set.
- `exports/fonts/` is DejaVu Sans (`@fontsource/dejavu-sans` 5.3.1), for the letters that the fonts of the report cards lack. A letter that none of them has (Chinese, some emoji) fails the export with `letters_not_printed`: it would print as an empty box.
- OpenAPI: `uv run python manage.py spectacular --file schema.yml` (from `backend/`, with `.env` exported).
