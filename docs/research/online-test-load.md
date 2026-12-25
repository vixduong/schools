# Two hundred students in one online test

Measured on 2026-12-25 with `scripts/load-online-test.py` (how to run it: `backend/README.md`). The numbers are a laptop's, with the students, the server and the database on the same machine. They say that the application holds and where it would not; they are no promise for a VPS.

**Answer:** 200 students can start, save and hand in one test together. With 4 or 9 workers on a calm machine, no request failed, the 95th percentile was at most 1.2 s for a start and 0.1 s for a save, and everything saved was there. No fault of the application was found and no application code was changed for it.

## What was measured

- 200 students in five classes, one test of 20 questions of the four kinds, one attempt, one minute long. The class's window is that same minute, so all deadlines are the same instant.
- As the page does (`frontend/src/lib/attempts.ts`): the list, the start (all within 2 s, and every tenth student presses twice), the list and the attempt again, then two answers every 3 to 5 s. In the last 5 s the last answers, the handing in and the list. After a failure the same request again a second later. Pictures are not in it.
- Sessions are written to the database: sign-in is rate limited and is not measured.
- Settings of production (`DJANGO_DEBUG=0`, secure cookies, https by the proxy's header), Postgres 16.15 in Docker as `compose.yaml` has it (100 connections, 128 MB of shared buffers, durable writes), no TLS, no proxy and no network between.
- **The server**: `docs/tech-stack.md` names none for production. Django's deployment page lists [Gunicorn](https://docs.djangoproject.com/en/5.2/howto/deployment/wsgi/gunicorn/) first, so Gunicorn 27.0.1 was used, by `uv run --with` and without a dependency. The choice is the owner's.
- Machine: MacBook with an Apple M1 Pro (8 processors, 16 GB), macOS 27.2.1, Docker Desktop with 8 processors and 7.7 GB.

## Results

As the student waits, failures and repeats included, in milliseconds: p50 / p95 / p99 / max. Between 14:35 and 14:45, load average 4 to 6. About 4,100 requests a run.

| Workers × threads | Start (220) | Read the attempt (200) | Save (about 2,900) | Hand in (200) | List (600) | Connections |
|---|---|---|---|---|---|---|
| 9 × 1 | 171 / 257 / 266 / 269 | 159 / 245 / 259 / 261 | 30 / 47 / 62 / 79 | 34 / 61 / 69 / 73 | 28 / 238 / 562 / 616 | 9 |
| 9 × 1, again | 214 / 391 / 407 / 417 | 232 / 382 / 391 / 396 | 28 / 40 / 77 / 105 | 40 / 91 / 101 / 114 | 30 / 374 / 431 / 483 | 9 |
| 4 × 4 | 116 / 387 / 445 / 483 | 95 / 392 / 461 / 466 | 30 / 49 / 67 / 123 | 36 / 79 / 94 / 116 | 38 / 307 / 411 / 453 | 16 |
| 4 × 4, again | 476 / 1219 / 1299 / 1305 | 206 / 1185 / 1286 / 1287 | 28 / 48 / 64 / 312 | 34 / 69 / 103 / 104 | 33 / 1067 / 1247 / 1303 | 16 |
| 4 × 4, again | 146 / 515 / 545 / 574 | 79 / 478 / 531 / 540 | 29 / 53 / 68 / 103 | 34 / 59 / 70 / 81 | 37 / 332 / 504 / 519 | 16 |
| 9 × 2 | 92 / 863 / 881 / 887 | 36 / 842 / 863 / 869 | 30 / 52 / 110 / 230 | 44 / 102 / 182 / 184 | 33 / 396 / 851 / 873 | 18 |
| **2 × 1** | 1023 / **3784** / 3854 / 3874 | 1142 / 1334 / 1347 / 3271 | 35 / 1194 / 1896 / 3162 | 1227 / 1466 / 1523 / 1530 | 782 / 1417 / 1500 / 1516 | 2 |

- **Errors**: none, but for 2 × 1: 107 refused connections (99 of a start, 2 of a reading, 6 of a save), each answered when it was sent again. No answer of the application was an error.
- **In the database**, after each of these runs: 200 attempts, one for each student, all handed in by their student; every answer that the server had called taken (5,500 to 5,800) stored as it was sent, and the newest one counting; 3,000 marks.
- **Locks**: at most one connection waited for one, at any of the looks five times a second.
- **Inside Django** a request took 17 to 95 ms at the median and at most 153 ms at the 99th percentile, the list apart (its first ones in each worker take about half a second, for the code is loaded then). The rest of the time is waiting for a free worker.
- **Processor time**: 12 to 14 ms a request in the server, the database's not counted.

## Where it breaks

- **Two workers are too few.** Starting is the peak: some 620 requests in 2 to 3 s. Two workers serve about 80 a second, so they queue, and this Mac refuses connections beyond 128 waiting (`kern.ipc.somaxconn`), which costs a student a second each time. A Linux server takes 2048 (Gunicorn's own limit; the kernel's is 4096), so there they should only wait. It is the server's size, not a slow query or a lock: inside Django each took 17 to 29 ms.
- **A machine that is busy with something else.** At a load average of 25 to 31 (other test runs on the same 8 processors) a request took 0.2 to 0.4 s inside Django, ten times as long. With 9 × 1 the 95th percentile, over single tries, was 6 to 8 s, with some 4,200 refused connections; with 9 × 2 it was up to 48 s until the answer, with a thousand requests given up after 15 s. Then 183 and 180 of the 200 attempts ended by their time, and answers that came too late were refused, as designed. Every answer called taken was stored, and there was one attempt for each student. So the API's machine should not share its processors with the builds of exports.
- Threads did not help here: 9 × 2 waited longer at the start than 9 × 1, probably because a worker with threads takes connections that it cannot serve yet while another is idle (not looked into). But Gunicorn's own worker without threads needs a proxy before it that buffers slow clients ([its design page](https://gunicorn.org/design/)).

## Not measured

A VPS, the network, TLS and Cloudflare; pictures in the questions; several Schools or tests at once; teachers marking meanwhile; a database that is years old (this one held a few runs); the browser.
