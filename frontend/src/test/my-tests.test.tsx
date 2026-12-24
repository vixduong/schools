import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { SavedAnswers, Take } from "@/api/my-tests";
import { clockOf, openAnswers } from "@/lib/attempts";
import { clearDrafts } from "@/lib/drafts";
import { ME, type Reply, renderApp } from "./render-app";

// The device's clock is wrong by a day and two hours in every test: only the server's counts.
const DEVICE = Date.parse("2026-12-29T02:00:00Z");
const START = Date.parse("2026-12-28T00:00:00Z"); // 7:00 in Vietnam
const MINUTE = 60_000;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: DEVICE });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const option = (id: string, text: string) => ({ id, content: said(text) });
type Given = string | Record<string, boolean> | null;
type Item = {
  id: number;
  kind: string;
  content: unknown;
  options: { id: string; content: unknown }[];
  points: string;
};
const item = (id: number, kind: string, text: string, options: Item["options"] = []): Item => ({
  id,
  kind,
  content: said(text),
  options,
  points: "1.00",
});
const ITEMS = [
  item(31, "single_choice", "Chất nào chua?", [option("a", "Muối"), option("b", "Giấm")]),
  item(32, "true_false", "Về axit", [option("s1", "Làm quỳ đỏ"), option("s2", "Có vị ngọt")]),
  item(33, "short_answer", "Hóa trị của oxi?"),
  item(34, "written", "Trình bày cách pha loãng."),
];
const student = (id: number, display_name: string) => ({
  ...ME,
  account: { id, display_name },
  capabilities: [{ action: "tests.take", scopes: [{ kind: "class", access: "write" }] }],
});
const AN = student(1, "An");
const BINH = student(2, "Bình");
const MY_TEST = {
  id: 7,
  title: "Kiểm tra axit",
  subject_name: "Hóa học",
  kind: "regular",
  instructions: said("Làm bài nghiêm túc") as unknown,
  minutes: 45,
  attempts: 1,
  attempts_used: 0,
  opens_at: "2026-12-28T07:00:00+07:00",
  closes_at: "2026-12-28T08:00:00+07:00",
  state: "open",
  running: null as number | null,
};
type Row = { item: number; answer: Given; seq: number; base: number };

/** The server of An's attempt 9, by the rules of the backend's attempt_views: its own clock, the
 * ten seconds, "base", the size limit. "net" is the way to it. */
function school({ items = ITEMS, list = [MY_TEST], minutes = 45 } = {}) {
  const began = performance.now();
  const stored = new Map<number, { seq: number; answer: Given }>();
  const attempt = {
    status: "running",
    deadline: START + minutes * MINUTE,
    submitted_at: null as string | null,
    submitted_by: "",
  };
  const puts: Row[][] = [];
  const posts: { path: string; body: { unanswered_ok?: boolean } }[] = [];
  const server = {
    me: AN,
    list,
    stored,
    attempt,
    puts,
    posts,
    slept: 0, // what the device's clocks do not count
    net: {
      down: false, // nothing arrives
      lost: false, // a write arrives and its reply does not
      hold: undefined as Promise<unknown> | undefined, // a write waits
      reply: undefined as ((path: string) => Reply | undefined) | undefined,
    },
    now: () => START + (performance.now() - began) + server.slept,
    /** What another device does. */
    elsewhere: (id: number, answer: Given) =>
      stored.set(id, { seq: (stored.get(id)?.seq ?? 0) + 1, answer }),
    end: (by: string) => {
      if (attempt.status !== "running") return;
      attempt.status = "submitted";
      attempt.submitted_by = by;
      attempt.submitted_at = new Date(Math.min(server.now(), attempt.deadline)).toISOString();
    },
    endOverdue: () => {
      if (server.now() > attempt.deadline + 10_000) server.end("time");
    },
    take: () => ({
      id: 9,
      title: "Kiểm tra axit",
      subject_name: "Hóa học",
      instructions: said("Làm bài nghiêm túc"),
      number: 1,
      started_at: new Date(START).toISOString(),
      ...attempt,
      deadline: new Date(attempt.deadline).toISOString(),
      now: new Date(server.now()).toISOString(),
      items:
        attempt.status === "running"
          ? items.map((i) => ({
              ...i,
              given: stored.get(i.id)?.answer ?? null,
              seq: stored.get(i.id)?.seq ?? 0,
            }))
          : [],
    }),
    save: (rows: Row[]) => {
      const same = (a: Given, b: Given) =>
        typeof a === "object" && a && typeof b === "object" && b
          ? JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
          : a === b;
      const inTime = attempt.status === "running" && server.now() <= attempt.deadline + 10_000;
      const answers = rows.map((row) => {
        const was = stored.get(row.item);
        const counts = (r = was) => !!r && r.seq === row.seq && same(r.answer, row.answer);
        const newer = !!was && !counts() && was.seq > Math.min(row.base, row.seq - 1);
        if (inTime && !newer && !counts())
          stored.set(row.item, { seq: row.seq, answer: row.answer });
        const is = stored.get(row.item);
        return {
          item: row.item,
          seq: is?.seq ?? 0,
          taken: counts(is),
          newer_elsewhere: newer,
          given: newer ? (is?.answer ?? null) : null,
        };
      });
      server.endOverdue();
      return { ...server.take(), answers };
    },
    handler: async (r: Request): Promise<Reply | undefined> => {
      const { pathname } = new URL(r.url);
      const text = r.method === "GET" ? "" : await r.clone().text();
      if (server.net.down) throw new TypeError("Failed to fetch");
      if (pathname === "/api/auth/me/") return { status: 200, body: server.me };
      if (pathname === "/api/auth/logout/") return { status: 204 };
      if (!pathname.startsWith("/api/online-tests/my-")) return;
      if (server.me !== AN)
        return pathname.endsWith("my-tests/") ? { status: 200, body: [] } : { status: 404 };
      if (r.method !== "GET") {
        if (server.net.hold) await server.net.hold;
        const forced = server.net.reply?.(pathname);
        if (forced) return forced;
      }
      server.endOverdue();
      const answer = (): Reply => {
        if (pathname.endsWith("/my-tests/")) return { status: 200, body: server.list };
        if (pathname.endsWith("/answers/")) {
          if (new Blob([text]).size > 1024 * 1024)
            return { status: 400, body: { content: ["too_large"] } };
          const rows = (JSON.parse(text) as { answers: Row[] }).answers;
          puts.push(rows);
          if (rows.some((row) => row.answer === "xấu"))
            return { status: 400, body: { answers: ["does_not_fit"] } };
          return { status: 200, body: server.save(rows) };
        }
        if (r.method === "POST") {
          const body = text ? JSON.parse(text) : {};
          posts.push({ path: pathname, body });
          if (pathname.endsWith("/submit/")) {
            const missing = items.filter((i) => {
              const given = stored.get(i.id)?.answer;
              return typeof given === "string"
                ? !given.trim()
                : !given || Object.keys(given).length < i.options.length;
            });
            if (missing.length && !body.unanswered_ok && attempt.status === "running")
              return { status: 400, body: { unanswered: missing.map((i) => i.id) } };
            server.end("student");
          } else server.list = server.list.map((t) => ({ ...t, running: 9 }));
          return { status: 200, body: server.take() };
        }
        return { status: 200, body: server.take() };
      };
      const reply = answer();
      if (r.method !== "GET" && server.net.lost) throw new TypeError("Failed to fetch");
      return reply;
    },
  };
  return server;
}
type Server = ReturnType<typeof school>;

const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const sit = async (server: Server = school()) => {
  const app = await renderApp("/my-tests/attempts/9", server.handler);
  await screen.findByRole("heading", { name: "Kiểm tra axit", level: 1 });
  return { server, ...app };
};
/** The page is loaded again: nothing is left but what the browser stores. */
const reload = (server: Server) => {
  cleanup();
  return sit(server);
};
const field = (n: number) => screen.getByLabelText("Trả lời câu " + n) as HTMLTextAreaElement;
const type = (n: number, value: string) => fireEvent.change(field(n), { target: { value } });
const truth = (statement: string, name: "Đúng" | "Sai") =>
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Câu 2, ý " + statement })).getByLabelText(name),
  );
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const inDialog = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name });
const savedText = () => screen.queryByText(/^Đã lưu/);
const NOT_SAVED = /Chưa lưu, đang thử lại/;
const refuseSavings = (server: Server) => {
  server.net.reply = (path) => (path.endsWith("/answers/") ? { status: 502 } : undefined);
};

describe("the list", () => {
  test("says what is open, to come and done, and starts only what is open", async () => {
    const server = school({
      list: [
        MY_TEST,
        { ...MY_TEST, id: 8, title: "Bài sắp tới", state: "upcoming" },
        { ...MY_TEST, id: 10, title: "Bài đã làm", state: "done", attempts_used: 1 },
        { ...MY_TEST, id: 11, title: "Bài bỏ lỡ", state: "done" },
      ],
    });
    await renderApp("/my-tests", server.handler);
    const open = await screen.findByRole("region", { name: "Đang mở" });
    expect(open).toHaveTextContent("Kiểm tra axit");
    expect(open).toHaveTextContent("Hóa học · Thường xuyên · 45 phút");
    expect(open).toHaveTextContent("Làm bài nghiêm túc");
    expect(open).toHaveTextContent(/0?7:00 28\/12\/26 đến 0?8:00 28\/12\/26/);
    expect(screen.getByRole("region", { name: "Sắp mở" })).toHaveTextContent("Bài sắp tới");
    const done = screen.getByRole("region", { name: "Đã xong" });
    expect(done).toHaveTextContent("Đã làm 1 lần");
    expect(done).toHaveTextContent("Bạn chưa làm bài này");
    expect(screen.getAllByRole("button", { name: /^Bắt đầu làm/ })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Bài kiểm tra" })).toHaveAttribute("href", "/my-tests");
  });

  test("an empty list and one that cannot be read are told apart", async () => {
    await renderApp("/my-tests", school({ list: [] }).handler);
    expect(await screen.findByText("Chưa có bài kiểm tra nào cho lớp bạn.")).toBeInTheDocument();
    cleanup();
    const { handler } = school();
    await renderApp("/my-tests", (r) =>
      r.url.endsWith("/my-tests/") ? { status: 500 } : handler(r),
    );
    await later(10_000);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Không tải được bài kiểm tra/);
  });

  test("a test that opens while the list is on the screen can be started", async () => {
    const server = school({ list: [{ ...MY_TEST, state: "upcoming" }] });
    await renderApp("/my-tests", server.handler);
    await screen.findByRole("region", { name: "Sắp mở" });
    server.list = [MY_TEST];
    await later(MINUTE);
    expect(button("Bắt đầu làm, Kiểm tra axit")).toBeInTheDocument();
  });

  test("starting asks first, sends one start for two presses, and stays open meanwhile", async () => {
    const server = school();
    let release!: () => void;
    server.net.hold = new Promise<void>((resolve) => (release = resolve));
    const { history } = await renderApp("/my-tests", server.handler);
    await press("Bắt đầu làm, Kiểm tra axit");
    expect(screen.getByRole("dialog")).toHaveTextContent("45 phút");
    const start = inDialog("Bắt đầu làm");
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(start).toBeDisabled());
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => release());
    await waitFor(() => expect(history.location.pathname).toBe("/my-tests/attempts/9"));
    expect(server.posts).toHaveLength(1);
  });

  test("a start whose reply is lost is not sent again: the list says it runs", async () => {
    const server = school();
    server.net.lost = true;
    await renderApp("/my-tests", server.handler);
    await press("Bắt đầu làm, Kiểm tra axit");
    fireEvent.click(inDialog("Bắt đầu làm"));
    expect(await screen.findByRole("link", { name: "Làm tiếp, Kiểm tra axit" })).toHaveAttribute(
      "href",
      "/my-tests/attempts/9",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(server.posts).toHaveLength(1);
  });

  test("a start that hangs is given up, and can be pressed again", async () => {
    const server = school();
    server.net.hold = new Promise(() => {});
    const { history } = await renderApp("/my-tests", server.handler);
    await press("Bắt đầu làm, Kiểm tra axit");
    fireEvent.click(inDialog("Bắt đầu làm"));
    await later(20_000);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeInTheDocument();
    server.net.hold = undefined;
    await waitFor(() => expect(inDialog("Bắt đầu làm")).toBeEnabled());
    fireEvent.click(inDialog("Bắt đầu làm"));
    await waitFor(() => expect(history.location.pathname).toBe("/my-tests/attempts/9"));
  });

  test("a start opens the test also when the list hears of it first", async () => {
    const server = school();
    let release!: () => void;
    server.net.hold = new Promise<void>((resolve) => (release = resolve));
    const { history } = await renderApp("/my-tests", server.handler);
    await screen.findByRole("region", { name: "Đang mở" });
    await later(50_000);
    await press("Bắt đầu làm, Kiểm tra axit");
    fireEvent.click(inDialog("Bắt đầu làm"));
    server.list = [{ ...MY_TEST, running: 9 }];
    await later(11_000);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    act(() => release());
    await waitFor(() => expect(history.location.pathname).toBe("/my-tests/attempts/9"));
  });

  test("a refused start says why", async () => {
    const server = school();
    server.net.reply = () => ({ status: 400, body: { constraint: ["attempt_in_window"] } });
    await renderApp("/my-tests", server.handler);
    await press("Bắt đầu làm, Kiểm tra axit");
    fireEvent.click(inDialog("Bắt đầu làm"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Bài chưa mở hoặc đã đóng.");
  });

  test("the ticket stays when reading the list again fails", async () => {
    const server = school({ list: [{ ...MY_TEST, running: 9 }] });
    const child = { id: 4, name: "An", class_name: "8A", left: false };
    let refused = 0;
    let broken = false;
    await renderApp("/guardian", (r) => {
      if (r.url.endsWith("/portal/children/")) return { status: 200, body: [child] };
      if (!broken || !r.url.endsWith("/my-tests/")) return server.handler(r);
      refused++;
      return { status: 500 };
    });
    await screen.findByRole("link", { name: "Làm tiếp, Kiểm tra axit" });
    broken = true;
    await later(MINUTE + 10_000);
    expect(refused).toBeGreaterThan(2); // the retries are over
    expect(screen.getByRole("link", { name: "Làm tiếp, Kiểm tra axit" })).toBeInTheDocument();
  });

  test("the first page has a ticket for an open test, and only a student is asked for theirs", async () => {
    const { handler } = school({ list: [{ ...MY_TEST, running: 9 }] });
    const child = { id: 4, name: "An", class_name: "8A", left: false };
    await renderApp("/guardian", (r) =>
      r.url.endsWith("/portal/children/") ? { status: 200, body: [child] } : handler(r),
    );
    expect(await screen.findByText("Bài kiểm tra đang mở")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Làm tiếp, Kiểm tra axit" })).toBeInTheDocument();
    cleanup();
    const { calls } = await renderApp("/guardian", (r) => {
      if (r.url.endsWith("/portal/children/")) return { status: 200, body: [child] };
      return r.url.endsWith("/auth/me/") ? { status: 200, body: ME } : handler(r);
    });
    await screen.findByRole("heading", { name: "An", level: 1 });
    expect(screen.queryByRole("link", { name: "Bài kiểm tra" })).not.toBeInTheDocument();
    expect(calls.some((r) => r.url.includes("my-tests"))).toBe(false);
  });
});

test("an option that is a table goes by the words in it", async () => {
  const table = {
    type: "table",
    content: [
      { type: "tableRow", content: [{ type: "tableCell", content: said("Muối ăn").content }] },
    ],
  };
  const options = [
    { id: "a", content: { v: 1, type: "doc", content: [table] } },
    option("b", "Giấm"),
  ];
  await sit(school({ items: [item(31, "single_choice", "Chất nào chua?", options)] }));
  expect(screen.getByRole("radio", { name: /^A\..*Muối ăn/ })).toBeInTheDocument();
});

describe("saving", () => {
  test("each kind is saved a second after its change, with the time the server says", async () => {
    const { server } = await sit();
    fireEvent.click(screen.getByRole("radio", { name: /Giấm/ }));
    truth("a", "Đúng");
    type(3, "2");
    type(4, "Rót axit vào nước");
    expect(savedText()).not.toBeInTheDocument();
    expect(server.puts).toHaveLength(0);
    await later(1100);
    expect(server.puts).toEqual([
      [
        { item: 31, answer: "b", seq: 1, base: 0 },
        { item: 32, answer: { s1: true }, seq: 1, base: 0 },
        { item: 33, answer: "2", seq: 1, base: 0 },
        { item: 34, answer: "Rót axit vào nước", seq: 1, base: 0 },
      ],
    ]);
    expect(savedText()).toHaveTextContent(/^Đã lưu 0?7:00:0\d$/);
    // The next change of one goes over what was taken, alone.
    type(3, "II");
    expect(savedText()).not.toBeInTheDocument();
    await later(1100);
    expect(server.puts[1]).toEqual([{ item: 33, answer: "II", seq: 2, base: 1 }]);
  });

  test("leaving a field saves at once, and typing without a pause within ten seconds", async () => {
    const { server } = await sit();
    type(3, "2");
    fireEvent.blur(field(3));
    await later(50);
    expect(server.puts).toHaveLength(1);
    for (let i = 0; i < 22; i++) {
      type(4, "x".repeat(i + 1));
      await later(500);
    }
    expect(server.puts.length).toBeGreaterThan(1);
  });

  test("a failed saving says so, tries again by itself and never says saved before", async () => {
    const { server } = await sit();
    server.net.down = true;
    type(3, "2");
    await later(1100);
    expect(screen.getByRole("status", { name: "Lưu bài" })).toHaveTextContent(NOT_SAVED);
    expect(savedText()).not.toBeInTheDocument();
    server.net.down = false;
    await later(3100);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(savedText()).toBeInTheDocument();
    expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
  });

  test.each([500, 403, 429])("a %s is no saving either", async (status) => {
    const { server } = await sit();
    server.net.reply = () => ({ status });
    type(3, "2");
    await later(1100);
    expect(savedText()).not.toBeInTheDocument();
    expect(screen.getByText(NOT_SAVED)).toBeInTheDocument();
    server.net.reply = undefined;
    await later(3100);
    expect(server.stored.get(33)?.answer).toBe("2");
  });

  test("the page and what is typed stay when reading the attempt again fails", async () => {
    const server = school();
    let refused = 0;
    let broken = false;
    await renderApp("/my-tests/attempts/9", (r) => {
      if (!broken || r.method !== "GET" || !r.url.endsWith("/my-attempts/9/"))
        return server.handler(r);
      refused++;
      return { status: 500 };
    });
    await screen.findByRole("heading", { name: "Kiểm tra axit", level: 1 });
    broken = true;
    type(3, "2");
    await later(MINUTE + 10_000);
    expect(refused).toBeGreaterThan(2); // the retries are over
    expect(field(3)).toHaveValue("2");
    expect(server.stored.get(33)?.answer).toBe("2");
  });

  test("a request that hangs does not hold the savings after it", async () => {
    const { server } = await sit();
    server.net.hold = new Promise(() => {});
    type(3, "2");
    await later(1100);
    server.net.hold = undefined;
    type(4, "Rót axit");
    await later(13_000);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(server.stored.get(34)?.answer).toBe("Rót axit");
    expect(savedText()).toBeInTheDocument();
  });

  test("one saving is out at a time", async () => {
    const { server } = await sit();
    let release!: () => void;
    let asked = 0;
    server.net.hold = new Promise<void>((resolve) => (release = resolve));
    server.net.reply = () => void asked++;
    type(3, "2");
    await later(1100);
    type(4, "Rót axit");
    fireEvent.blur(field(4));
    await later(2000);
    expect(server.puts).toHaveLength(0);
    server.net.hold = undefined;
    act(() => release());
    await later(1500);
    expect(asked).toBe(2);
    expect(server.puts.map((rows) => rows.map((r) => r.item))).toEqual([[33], [34]]);
  });

  test("offline, typing goes on; a reload keeps it, and it is sent when the network is back", async () => {
    const { server } = await sit();
    type(3, "1");
    await later(1100);
    server.net.down = true;
    type(3, "2");
    fireEvent.click(screen.getByRole("radio", { name: /Giấm/ }));
    await later(1100);
    server.net.down = false;
    refuseSavings(server);
    await reload(server);
    expect(field(3)).toHaveValue("2");
    expect(screen.getByRole("radio", { name: /Giấm/ })).toBeChecked();
    expect(savedText()).not.toBeInTheDocument();
    server.net.reply = undefined;
    fireEvent(window, new Event("online"));
    await later(100);
    expect(server.stored.get(33)).toEqual({ seq: 2, answer: "2" });
    expect(server.stored.get(31)).toEqual({ seq: 1, answer: "b" });
    await reload(server);
    const sent = server.puts.length;
    await later(5000);
    expect(server.puts).toHaveLength(sent);
  });

  test("after a lost reply the same goes out again, then what was typed since, over it", async () => {
    const { server } = await sit();
    server.net.lost = true;
    type(4, "Rót");
    await later(1100);
    type(4, "Rót axit");
    server.net.lost = false;
    await later(3000);
    expect(server.puts).toEqual([
      [{ item: 34, answer: "Rót", seq: 1, base: 0 }],
      [{ item: 34, answer: "Rót", seq: 1, base: 0 }],
      [{ item: 34, answer: "Rót axit", seq: 2, base: 1 }],
    ]);
    expect(screen.queryByRole("button", { name: /^Giữ của tôi/ })).not.toBeInTheDocument();
    expect(savedText()).toBeInTheDocument();
  });

  test("a lost reply and a reload: one's own words are nobody else's", async () => {
    const { server } = await sit();
    server.net.lost = true;
    type(4, "Rót");
    await later(1100);
    type(4, "Rót axit");
    server.net.lost = false;
    await reload(server);
    await later(1500);
    expect(field(4)).toHaveValue("Rót axit");
    expect(server.stored.get(34)).toEqual({ seq: 2, answer: "Rót axit" });
    expect(screen.queryByRole("button", { name: /^Giữ của tôi/ })).not.toBeInTheDocument();
  });

  test("a large queue is sent in parts the server takes", async () => {
    const items = Array.from({ length: 30 }, (_, i) => item(100 + i, "written", "Câu dài"));
    const { server } = await sit(school({ items }));
    server.net.down = true;
    for (let i = 1; i <= 30; i++) type(i, "ế".repeat(20_000));
    await later(1100);
    server.net.down = false;
    await later(4000);
    expect(server.stored.size).toBe(30);
    expect(server.puts.length).toBeGreaterThan(1);
    expect(savedText()).toBeInTheDocument();
  }, 20_000);

  test("an answer the server refuses is named and does not hold the others", async () => {
    const { server } = await sit();
    type(3, "xấu");
    type(4, "Rót axit");
    await later(1100);
    expect(server.stored.get(34)?.answer).toBe("Rót axit");
    expect(savedText()).not.toBeInTheDocument();
    expect(field(3)).toHaveAccessibleDescription(/không lưu được/);
    const sent = server.puts.length;
    await later(10_000);
    expect(server.puts).toHaveLength(sent);
    type(3, "2");
    await later(1100);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(savedText()).toBeInTheDocument();
  });

  test("characters the server cannot store do not reach it", async () => {
    const { server } = await sit();
    type(4, "a" + String.fromCharCode(0) + "b" + "🙂".charAt(0));
    await later(1100);
    expect(server.stored.get(34)?.answer).toBe("ab" + String.fromCharCode(0xfffd));
  });

  test("where the browser stores nothing, the page says not to close it", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    const { server } = await sit();
    server.net.down = true;
    type(3, "2");
    await later(1100);
    expect(screen.getByRole("status", { name: "Lưu bài" })).toHaveTextContent("đừng đóng trang");
  });

  test("leaving what this browser does not keep says that it is lost", async () => {
    const { server, history } = await sit();
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    server.net.down = true;
    type(3, "2");
    act(() => history.push("/my-tests"));
    await later(100);
    expect(asked.mock.lastCall?.[0]).toContain("được giữ trên máy này");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    type(4, "Rót axit");
    act(() => history.push("/my-tests"));
    await later(100);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(asked.mock.lastCall?.[0]).not.toContain("được giữ trên máy này");
    expect(asked.mock.lastCall?.[0]).toContain("sẽ mất");
  });

  test("an answer that could not be kept once leaves no older one behind", async () => {
    const { server } = await sit();
    refuseSavings(server);
    type(3, "1");
    await later(1100);
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    type(3, "2");
    server.net.reply = undefined;
    await later(5000);
    full.mockRestore();
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(JSON.stringify(localStorage)).not.toContain("attempt-9");
    await reload(server);
    await later(1100);
    expect(field(3)).toHaveValue("2");
    expect(screen.queryByRole("button", { name: /^Giữ của tôi/ })).not.toBeInTheDocument();
  });

  test("leaving with something unsaved asks, and saves first when it can", async () => {
    const { server, history } = await sit();
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    server.net.down = true;
    type(3, "2");
    act(() => history.push("/my-tests"));
    await later(100);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Trả lời câu 3")).toHaveValue("2");
    server.net.down = false;
    act(() => history.push("/my-tests"));
    await later(100);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Trả lời câu 3")).not.toBeInTheDocument();
    expect(server.stored.get(33)?.answer).toBe("2");
  });
});

describe("another device", () => {
  /** Question 4 is answered offline here; another device went on meanwhile. */
  const conflict = async () => {
    const { server } = await sit();
    server.net.down = true;
    type(4, "Ở đây");
    await later(1100);
    server.elsewhere(34, "Ở máy kia");
    type(3, "2");
    server.net.down = false;
    await later(3100);
    return server;
  };

  test("a newer answer from there is shown beside one's own, and nothing is replaced unasked", async () => {
    const server = await conflict();
    expect(server.stored.get(34)?.answer).toBe("Ở máy kia");
    expect(field(4)).toHaveValue("Ở đây");
    expect(screen.getByText("Ở máy kia")).toBeInTheDocument();
    expect(server.stored.get(33)?.answer).toBe("2"); // the others are saved
    expect(savedText()).not.toBeInTheDocument();
    await later(10_000);
    expect(server.stored.get(34)?.answer).toBe("Ở máy kia");
  });

  test("one's own is kept over the answer that was told", async () => {
    const server = await conflict();
    await press("Giữ của tôi, câu 4");
    await later(100);
    expect(server.puts.at(-1)).toEqual([{ item: 34, answer: "Ở đây", seq: 2, base: 1 }]);
    expect(server.stored.get(34)?.answer).toBe("Ở đây");
    expect(savedText()).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^Câu 4/ })).toHaveFocus();
  });

  test("the other one is taken without a saving", async () => {
    const server = await conflict();
    const sent = server.puts.length;
    await press("Lấy câu kia, câu 4");
    await later(5000);
    expect(field(4)).toHaveValue("Ở máy kia");
    expect(server.puts).toHaveLength(sent);
    expect(savedText()).toBeInTheDocument();
  });

  test("the choice is still asked after a reload", async () => {
    const server = await conflict();
    await reload(server);
    await later(100);
    expect(button("Giữ của tôi, câu 4")).toBeInTheDocument();
    expect(server.stored.get(34)?.answer).toBe("Ở máy kia");
  });

  test("the old answer typed back does not give way to the other device's unasked", async () => {
    const server = await conflict();
    type(4, ""); // as it was before
    await later(MINUTE + 1000);
    expect(field(4)).toHaveValue("");
    expect(button("Giữ của tôi, câu 4")).toBeInTheDocument();
    expect(savedText()).not.toBeInTheDocument();
    await reload(server);
    await later(100);
    expect(field(4)).toHaveValue("");
    expect(button("Giữ của tôi, câu 4")).toBeInTheDocument();
  });

  test("the same answer on both devices asks nothing", async () => {
    const { server } = await sit();
    server.net.down = true;
    truth("b", "Sai");
    truth("a", "Đúng");
    await later(1100);
    server.elsewhere(32, {});
    server.elsewhere(32, { s1: true, s2: false });
    server.net.down = false;
    await later(3100);
    expect(screen.queryByRole("button", { name: /^Giữ của tôi/ })).not.toBeInTheDocument();
    expect(savedText()).toBeInTheDocument();
  });

  test("what was not touched here follows the other device; what is typed here does not", async () => {
    const { server, queryClient } = await sit();
    refuseSavings(server);
    type(3, "đang gõ");
    server.elsewhere(33, "kia");
    server.elsewhere(34, "Ở máy kia");
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(field(4)).toHaveValue("Ở máy kia"));
    expect(field(3)).toHaveValue("đang gõ");
  });
});

test("the late reply to a saving given up confirms only what that one carried", async () => {
  const server = school();
  const take = server.take();
  const out: { rows: Row[]; reply: () => void }[] = [];
  const answers = openAnswers(
    1,
    { ...take, clock: clockOf(take) } as unknown as Take,
    (rows) =>
      new Promise((resolve) => {
        const reply = server.save(rows as Row[]) as unknown as SavedAnswers;
        out.push({ rows: rows as Row[], reply: () => resolve(reply) });
      }),
  );
  onTestFinished(answers.start());
  answers.change(33, "một");
  await later(1100);
  answers.change(33, "hai");
  await later(12_000);
  expect(out.map(({ rows }) => rows[0]?.answer)).toEqual(["một", "một"]);
  out[0]?.reply();
  await later(1100);
  expect(out.map(({ rows }) => rows[0]?.answer)).toEqual(["một", "một", "hai"]);
  out[1]?.reply();
  await later(100);
  expect(answers.get().of[33]).toMatchObject({ counted: "một", sent: { answer: "hai" } });
  out[2]?.reply();
  await later(100);
  expect(answers.get().of[33]).toMatchObject({ counted: "hai", base: 2 });
  expect(answers.get().of[33]?.sent).toBeUndefined();
  expect(JSON.stringify(localStorage)).not.toContain("attempt-9");
});

describe("two tabs of one browser", () => {
  /** The attempt open in a tab; its own way to the server can be down. */
  const tab = (server: Server) => {
    const take = server.take();
    const way = { down: false };
    const answers = openAnswers(
      1,
      { ...take, clock: clockOf(take) } as unknown as Take,
      async (rows) => {
        if (way.down) throw new Error("offline");
        return server.save(rows as Row[]) as unknown as SavedAnswers;
      },
    );
    const close = answers.start();
    onTestFinished(close);
    return { ...answers, way, close };
  };

  test("what one has saved takes nothing of the other's out of the storage", async () => {
    const server = school();
    const [one, two] = [tab(server), tab(server)];
    one.way.down = two.way.down = true;
    one.change(33, "2");
    two.change(34, "Rót axit");
    await later(1100);
    two.close();
    one.way.down = false;
    await later(3100);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(server.stored.has(34)).toBe(false);
    expect(tab(server).get().of[34]?.answer).toBe("Rót axit");
    await later(100);
    expect(server.stored.get(34)?.answer).toBe("Rót axit");
    expect(JSON.stringify(localStorage)).not.toContain("attempt-9");
  });

  test("of one question answered in both, the second is asked", async () => {
    const server = school();
    const [one, two] = [tab(server), tab(server)];
    one.change(33, "một");
    await later(1100);
    two.change(33, "hai");
    await later(1100);
    expect(server.stored.get(33)?.answer).toBe("một");
    expect(two.get().of[33]).toMatchObject({ answer: "hai", elsewhere: { answer: "một" } });
    two.choose(33, true);
    await later(100);
    expect(server.stored.get(33)?.answer).toBe("hai");
  });
});

describe("the clock", () => {
  const left = () => screen.getByRole("timer").textContent;
  /** By how many seconds the screen is off. */
  const off = (server: Server) => {
    const [minutes, seconds] = left()!.replace("Còn ", "").split(":").map(Number) as [
      number,
      number,
    ];
    return Math.abs(minutes * 60 + seconds - (server.attempt.deadline - server.now()) / 1000);
  };
  const reads = (r: Request) => r.method === "GET" && r.url.endsWith("/my-attempts/9/");

  test("goes by the server's, whatever the device's says or does", async () => {
    await sit();
    expect(left()).toMatch(/^Còn (45:00|44:59)$/);
    await later(5 * MINUTE);
    vi.setSystemTime(DEVICE + 24 * 60 * MINUTE);
    await later(1000);
    expect(left()).toMatch(/^Còn 39:5\d$/);
    expect(field(3)).toBeEnabled();
  });

  test("after a sleep the device did not count, the time is asked again at once", async () => {
    const { server } = await sit();
    server.slept = 20 * MINUTE;
    vi.setSystemTime(Date.now() + 20 * MINUTE);
    await later(1500);
    expect(left()).toMatch(/^Còn 24:5\d$/);
  });

  test("counts from the arrival of a reply, however long the request was on its way", async () => {
    const server = school();
    let arrive!: () => void;
    const way = new Promise<void>((resolve) => (arrive = resolve));
    await renderApp("/my-tests/attempts/9", async (r) => {
      if (reads(r)) await way;
      return server.handler(r);
    });
    await later(10_000);
    act(() => arrive());
    await screen.findByRole("timer");
    await later(600);
    expect(off(server)).toBeLessThan(2);
  });

  test("a reply that was long on its way back gives no time back", async () => {
    const server = school();
    let slow = false;
    await renderApp("/my-tests/attempts/9", async (r) => {
      const reply = await server.handler(r);
      if (slow && reads(r)) await new Promise((resolve) => setTimeout(resolve, 10_000));
      return reply;
    });
    await screen.findByRole("timer");
    slow = true;
    await later(MINUTE + 11_000);
    expect(off(server)).toBeLessThan(2);
  });

  test("a reading that hangs does not keep an early close from being heard", async () => {
    const server = school();
    let hangs = false;
    await renderApp("/my-tests/attempts/9", (r) => {
      if (!hangs || !reads(r)) return server.handler(r);
      hangs = false;
      return new Promise(() => {});
    });
    await screen.findByRole("timer");
    hangs = true;
    server.attempt.deadline = server.now();
    await later(2 * MINUTE);
    expect(hangs).toBe(false);
    expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
  });

  test("is announced at 10, 5 and 1 minutes, not each second", async () => {
    await sit(school({ minutes: 12 }));
    const spoken = () => screen.getByRole("status", { name: "Báo giờ" }).textContent;
    expect(spoken()).toBe("");
    await later(2 * MINUTE + 1000);
    expect(spoken()).toBe("Còn 10 phút");
    await later(2 * MINUTE);
    expect(spoken()).toBe("Còn 10 phút");
    await later(3 * MINUTE);
    expect(spoken()).toBe("Còn 5 phút");
    await later(4 * MINUTE);
    expect(spoken()).toBe("Còn 1 phút");
  });

  test("a class closed early ends the time here within a minute or so", async () => {
    const { server } = await sit();
    server.attempt.deadline = server.now();
    await later(MINUTE + 15_000);
    expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
  });
});

describe("the deadline", () => {
  test("what is being typed is sent in time, the fields close, and the server says it is over", async () => {
    const { server } = await sit(school({ minutes: 2 }));
    await later(server.attempt.deadline - server.now() - 700);
    type(3, "2");
    expect(server.puts).toHaveLength(0);
    await later(900);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(field(3)).toBeDisabled();
    expect(button("Nộp bài")).toBeDisabled();
    // The server has not ended it: the page does not say it did.
    expect(screen.queryByText(/Bài đã nộp/)).not.toBeInTheDocument();
    expect(screen.getByText(/Đã hết giờ/)).toBeInTheDocument();
    await later(13_000);
    expect(screen.getByText(/^Hết giờ\. Bài đã nộp lúc 0?7:02/)).toBeInTheDocument();
    expect(server.posts).toHaveLength(0);
  });

  test("what is typed behind a request that hangs still arrives in the ten seconds", async () => {
    const { server } = await sit(school({ minutes: 2 }));
    await later(server.attempt.deadline - server.now() - 1600);
    server.net.hold = new Promise(() => {});
    type(3, "2");
    await later(1100);
    type(4, "Rót axit");
    await later(2000);
    server.net.hold = undefined;
    await later(15_000);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(server.stored.get(34)?.answer).toBe("Rót axit");
    expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  // The first is sent a second later: 600 or 200 ms before the deadline, so that its reply comes
  // just before the retry goes out, or just after.
  test.each([
    [1600, "there"],
    [1600, "back"],
    [1200, "there"],
    [1200, "back"],
  ])(
    "typed over an answer %i ms before the end, with 4 s on the way %s, still counts",
    async (before, way) => {
      const server = school({ minutes: 2 });
      let slow = false;
      const wait = async (r: Request, where: string) => {
        if (slow && r.method === "PUT" && way === where)
          await new Promise((resolve) => setTimeout(resolve, 4000));
      };
      await renderApp("/my-tests/attempts/9", async (r) => {
        await wait(r, "there");
        const reply = await server.handler(r);
        await wait(r, "back");
        return reply;
      });
      await screen.findByRole("timer");
      await later(server.attempt.deadline - server.now() - before);
      slow = true;
      type(3, "1");
      await later(1050);
      type(3, "2");
      await later(20_000);
      expect(server.stored.get(33)?.answer).toBe("2");
      expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  test("what does not arrive is not said to be handed in, now or after coming back late", async () => {
    const { server } = await sit(school({ minutes: 2 }));
    await later(MINUTE);
    server.net.down = true;
    type(3, "2");
    await later(2 * MINUTE);
    expect(screen.getByText(/Còn 1 câu chưa gửi được/)).toBeInTheDocument();
    expect(screen.queryByText(/Bài đã nộp/)).not.toBeInTheDocument();
    server.net.down = false;
    await later(15_000);
    expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Câu 3 .*không được tính/);
    cleanup();
    await sit(server);
    await later(1000);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Câu 3 .*không được tính/);
  });

  test("a saving that had arrived with its reply lost is counted, and said so", async () => {
    const { server } = await sit(school({ minutes: 2 }));
    await later(MINUTE);
    server.net.lost = true;
    type(3, "2");
    await later(1100);
    server.net.down = true;
    await later(2 * MINUTE);
    server.net.lost = server.net.down = false;
    await later(15_000);
    expect(screen.getByText(/Bài đã nộp lúc/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("handing in", () => {
  test("names what is unanswered, half a true-or-false question too, and saves first", async () => {
    const { server } = await sit();
    type(3, "2");
    truth("a", "Đúng");
    await press("Nộp bài");
    expect(screen.getByRole("dialog")).toHaveTextContent("Chưa trả lời đủ: câu 1, 2, 4.");
    fireEvent.click(inDialog("Nộp luôn"));
    const over = await screen.findByText(/^Bài đã nộp lúc 0?7:00/);
    await waitFor(() => expect(over).toHaveFocus());
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(server.posts).toEqual([
      { path: "/api/online-tests/my-attempts/9/submit/", body: { unanswered_ok: true } },
    ]);
    expect(screen.queryByLabelText("Trả lời câu 3")).not.toBeInTheDocument();
  });

  test("what the server finds unanswered is asked before it is handed in", async () => {
    const { server } = await sit(school({ items: ITEMS.slice(2) }));
    type(1, "2");
    type(2, "Rót axit");
    await later(1100);
    server.elsewhere(34, " ");
    await press("Nộp bài");
    fireEvent.click(inDialog("Nộp bài"));
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveTextContent("Chưa trả lời đủ: câu 2."),
    );
    expect(server.attempt.status).toBe("running");
    await waitFor(() => expect(inDialog("Nộp luôn")).toBeEnabled());
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByText(/^Bài đã nộp lúc/)).toBeInTheDocument();
  });

  test("is not sent while an answer is not saved", async () => {
    const { server } = await sit();
    refuseSavings(server);
    type(3, "2");
    await press("Nộp bài");
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Chưa nộp được/);
    expect(server.posts).toHaveLength(0);
    expect(server.attempt.status).toBe("running");
  });

  test("waits for the choice between two answers", async () => {
    const { server } = await sit();
    server.elsewhere(33, "kia");
    type(3, "đây");
    await later(1100);
    await press("Nộp bài");
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(/câu 3/);
    expect(server.posts).toHaveLength(0);
  });

  test("that did not arrive is not shown as done, and can be sent again", async () => {
    const { server } = await sit();
    server.net.reply = (path) => (path.endsWith("/submit/") ? { status: 502 } : undefined);
    await press("Nộp bài");
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Chưa biết bài đã nộp chưa/);
    expect(screen.queryByText(/Bài đã nộp lúc/)).not.toBeInTheDocument();
    server.net.reply = undefined;
    await waitFor(() => expect(inDialog("Nộp luôn")).toBeEnabled());
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByText(/^Bài đã nộp lúc/)).toBeInTheDocument();
  });

  test("that hangs is given up, is not shown as done, and can be sent again", async () => {
    const { server } = await sit();
    await press("Nộp bài");
    server.net.hold = new Promise(() => {});
    fireEvent.click(inDialog("Nộp luôn"));
    await later(20_000);
    expect(screen.getByRole("alert")).toHaveTextContent(/Chưa biết bài đã nộp chưa/);
    server.net.hold = undefined;
    await waitFor(() => expect(inDialog("Nộp luôn")).toBeEnabled());
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByText(/^Bài đã nộp lúc/)).toBeInTheDocument();
  });

  test("whose reply was lost is shown as done once the server says so", async () => {
    const { server } = await sit();
    server.net.lost = true;
    await press("Nộp bài");
    fireEvent.click(inDialog("Nộp luôn"));
    expect(await screen.findByText(/^Bài đã nộp lúc/)).toBeInTheDocument();
    expect(server.posts).toHaveLength(1);
  });

  test("cannot be closed while it is out", async () => {
    const { server } = await sit();
    await press("Nộp bài");
    server.net.hold = new Promise(() => {});
    fireEvent.click(inDialog("Nộp luôn"));
    await waitFor(() => expect(inDialog("Làm tiếp")).toBeDisabled());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  test("on another device ends it here, and says what did not count", async () => {
    const { server } = await sit();
    server.end("student");
    type(4, "Rót axit");
    type(3, "2");
    await later(1500);
    expect(await screen.findByText(/^Bài đã nộp lúc/)).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Câu 3, 4 .*không được tính/);
  });
});

describe("a shared device", () => {
  test("signing out names what is unsaved, and leaves nothing for the next student", async () => {
    const { server, history } = await sit();
    refuseSavings(server);
    type(3, "của An");
    await later(1100);
    const asked = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(button("Đăng xuất"));
    await waitFor(() => expect(history.location.pathname).toBe("/login"));
    expect(asked.mock.calls[0]?.[0]).toContain("Còn 1 câu trả lời bài kiểm tra chưa lưu");
    expect(JSON.stringify(localStorage)).not.toContain("của An");
    server.net.reply = undefined;
    server.me = BINH;
    const sent = server.puts.length;
    await later(20_000);
    expect(server.puts).toHaveLength(sent);
    expect(JSON.stringify(localStorage)).not.toContain("của An");
  });

  test("a sign-out in another tab stops this one from storing or sending", async () => {
    const { server } = await sit();
    server.net.down = true;
    type(3, "của An");
    await later(1100);
    // What the other tab's sign-out does.
    localStorage.clear();
    localStorage.setItem("drafts-cleared:" + location.host, String(Date.now()));
    server.net.down = false;
    type(4, "của An nữa");
    await later(10_000);
    expect(server.puts).toHaveLength(0);
    expect(JSON.stringify(localStorage)).not.toContain("của An");
  });

  test("a sign-out marked later than now, by a clock since put right, stops nothing", async () => {
    localStorage.setItem("drafts-cleared:" + location.host, String(DEVICE + 24 * 60 * MINUTE));
    const { server } = await sit();
    refuseSavings(server);
    type(3, "2");
    expect(JSON.stringify(localStorage)).toContain("attempt-9");
    server.net.reply = undefined;
    await later(1100);
    expect(server.stored.get(33)?.answer).toBe("2");
    expect(savedText()).toBeInTheDocument();
  });

  test("a sign-out in another tab counts also after the device's clock went back", async () => {
    const { server } = await sit();
    vi.setSystemTime(DEVICE - 60 * MINUTE);
    clearDrafts(AN.account.id);
    type(4, "của An");
    await later(10_000);
    expect(server.puts).toHaveLength(0);
    expect(JSON.stringify(localStorage)).not.toContain("của An");
  });

  test.each(["before", "after"])(
    "what was typed %s a sign-out in another tab is not said to be kept",
    async (when) => {
      const { server, history } = await sit();
      server.net.down = true;
      if (when === "before") type(4, "của An");
      await later(1100);
      clearDrafts(AN.account.id);
      if (when === "after") type(4, "của An");
      await later(3100); // the next retry finds out
      expect(screen.getByRole("status", { name: "Lưu bài" })).toHaveTextContent(
        /^Chưa lưu: .* không gửi được nữa/,
      );
      const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
      fireEvent.click(button("Đăng xuất"));
      expect(asked.mock.lastCall?.[0]).toContain("Còn 1 câu trả lời bài kiểm tra chưa lưu");
      act(() => history.push("/my-tests"));
      await later(100);
      expect(asked.mock.lastCall?.[0]).not.toContain("được giữ trên máy này");
      expect(asked.mock.lastCall?.[0]).toContain("sẽ mất");
    },
  );

  test("signing out names also what only the open page holds", async () => {
    const { server } = await sit();
    refuseSavings(server);
    type(3, "1");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    type(3, "2");
    type(4, "Rót axit");
    await later(1100);
    const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(button("Đăng xuất"));
    expect(asked.mock.calls[0]?.[0]).toContain("Còn 2 câu trả lời bài kiểm tra chưa lưu");
  });

  test("another account in this browser sees and sends nothing of the first one's", async () => {
    const { server, queryClient } = await sit();
    refuseSavings(server);
    type(3, "của An");
    await later(1100);
    server.me = BINH;
    server.net.reply = undefined;
    await act(() => queryClient.invalidateQueries({ queryKey: ["me"] }));
    await later(15_000);
    expect(screen.getByText("Bình")).toBeInTheDocument();
    expect(screen.queryByLabelText("Trả lời câu 3")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Không mở được bài/);
    expect(server.stored.size).toBe(0);
    // An comes back on this device and finds the answer.
    server.me = AN;
    await reload(server);
    expect(field(3)).toHaveValue("của An");
  });
});

describe("the list of numbers", () => {
  test("says what is answered and marked, and takes the keyboard to the question", async () => {
    const { server } = await sit();
    const list = screen.getByRole("navigation", { name: "Danh sách câu" });
    const names = within(list)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([1, 2, 3, 4].map((n) => "Câu " + n + ", chưa trả lời"));
    type(3, "2");
    await press("Đánh dấu câu 3 để xem lại");
    const three = within(list).getByRole("button", { name: "Câu 3, đã trả lời, đã đánh dấu" });
    fireEvent.click(three);
    expect(screen.getByRole("heading", { name: /^Câu 3/ })).toHaveFocus();
    expect(screen.getByText("Đã trả lời 1/4 câu")).toBeInTheDocument();
    await later(1100);
    await reload(server);
    expect(button("Câu 3, đã trả lời, đã đánh dấu")).toBeInTheDocument();
  });
});
