import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type Reply, renderApp, stallReads } from "./render-app";
import {
  AVERAGE,
  CARD,
  DETAIL,
  member,
  PRIMARY_SUBJECT,
  SUBJECT_RESULT,
  YEAR_RESULT,
} from "./report-card-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const TEACHER = member("report_card.sign_subject", "scores.enter");
const HOMEROOM = member("report_card.sign_class", "leave_request.approve");
const PRINCIPAL = member("report_card.sign_principal", "gradebook.review");

const sha = (id: number) => String(id).repeat(64).slice(0, 64);
const NUMBER = (id: number) => CARD(id, "").number;
const STATUS_OF: Record<string, string> = {
  subject: "signing_subjects",
  homeroom: "signing_homeroom",
  principal: "signing_principal",
  school: "signing_school",
};
const TO_CHECK = (id: number, student_name: string, over: Record<string, unknown> = {}) => ({
  id,
  sha256: sha(id),
  student: 100 + id,
  student_name,
  number: NUMBER(id),
  subject_result: SUBJECT_RESULT(1, "Toán") as unknown,
  year_result: null as unknown,
  ...over,
});
const WHOLE = (id: number, name: string) =>
  TO_CHECK(id, name, { subject_result: null, year_result: YEAR_RESULT() });
const GROUP = (over: Record<string, unknown> = {}) => ({
  school_class: 5,
  class_name: "7A",
  step: "subject",
  subject: 1 as number | null,
  subject_name: "Toán" as string | null,
  waiting: null as number | null,
  cards: [TO_CHECK(1, "An"), TO_CHECK(2, "Bình")],
  ...over,
});
const HOMEROOM_GROUP = (over: Record<string, unknown> = {}) =>
  GROUP({
    step: "homeroom",
    subject: null,
    subject_name: null,
    cards: [WHOLE(1, "An"), WHOLE(2, "Bình")],
    ...over,
  });
const REQUEST = (status: string, id = 70) => ({
  id,
  school_class: 5,
  step: "subject",
  subject: 1,
  status,
  created_at: "2027-06-01T03:00:00Z",
  finished_at: status === "waiting" ? null : "2027-06-01T03:01:00Z",
});

type Server = {
  groups: ReturnType<typeof GROUP>[];
  status: string;
  ended: Record<number, string>; // requests whose status is not `status`
  account: string | null;
  schoolAccount: string | null;
};

/** `/sign` for `me`: the lists and the request read from `server`, which `ask` (the answer to a
 * signing request) and the test may move. */
async function openSign({
  me = TEACHER,
  groups = [GROUP()],
  account = "lan.nt" as string | null,
  schoolAccount = "truong" as string | null,
  ask = (server) => {
    server.status = "waiting";
    server.groups = server.groups.map((g) => ({ ...g, waiting: 70, cards: [] }));
    return { status: 201, body: REQUEST("waiting") };
  },
  put = (body) => ({ status: 200, body: { provider: "mysign", ...(body as object) } }),
  provider = true,
  path = "/sign",
  hold,
}: {
  hold?: Promise<unknown>; // a card is answered only once this resolves
  me?: ReturnType<typeof member>;
  groups?: ReturnType<typeof GROUP>[];
  account?: string | null;
  schoolAccount?: string | null;
  ask?: (server: Server) => Reply;
  put?: (body: unknown) => Reply;
  provider?: boolean;
  path?: string;
} = {}) {
  const writes: { path: string; body: unknown }[] = [];
  const server: Server = { groups, status: "waiting", ended: {}, account, schoolAccount };
  const app = await renderApp(path, async (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
    if (pathname === "/api/setup/gradebooks/mine/") return { status: 200, body: [] };
    if (/report-cards\/\d+\/$/.test(pathname)) {
      const id = Number(pathname.split("/").at(-2));
      await hold;
      const step = server.groups.find((g) => g.cards.some((c) => c.id === id))?.step;
      const status = STATUS_OF[step ?? "subject"];
      return { status: 200, body: DETAIL(CARD(id, id === 1 ? "An" : "Bình", { status })) };
    }
    if (!/to-sign|sign(ing|er)-/.test(pathname)) return undefined;
    if (!provider) return { status: 409, body: { status: ["no_provider"] } };
    if (pathname === "/api/setup/report-cards/to-sign/")
      return { status: 200, body: server.groups };
    const asked = /signing-requests\/(\d+)\/$/.exec(pathname);
    if (asked) {
      const id = Number(asked[1]);
      return { status: 200, body: REQUEST(server.ended[id] ?? server.status, id) };
    }
    if (r.method !== "GET") {
      const body = await r.json();
      writes.push({ path: pathname, body });
      return r.method === "PUT" ? put(body) : ask(server);
    }
    if (pathname === "/api/setup/signer-credential/")
      return { status: 200, body: { provider: "mysign", credential_id: server.account } };
    if (pathname === "/api/setup/signer-credential/school/")
      return { status: 200, body: { provider: "mysign", credential_id: server.schoolAccount } };
  });
  return { ...app, writes, server };
}

const count = (calls: Request[], path: string) =>
  calls.filter((r) => new URL(r.url).pathname === `/api/setup/${path}`).length;
const group = (name: string) => screen.findByRole("region", { name });
const pick = (within_: HTMLElement, name: string) =>
  within(within_).getByRole("checkbox", { name: `Chọn học bạ của ${name}` });
const signButton = (within_: HTMLElement) => within(within_).getByRole("button", { name: /^Ký/ });

test("a subject teacher sees every value of their subject, and nothing is chosen for them", async () => {
  await openSign({
    groups: [
      GROUP({
        cards: [
          TO_CHECK(1, "An", {
            subject_result: SUBJECT_RESULT(1, "Toán", {
              semester_1: AVERAGE("6.5", { carried: true }),
            }),
          }),
          TO_CHECK(2, "Bình", {
            subject_result: SUBJECT_RESULT(1, "Toán", {
              semester_1: null,
              semester_2: AVERAGE(null, { result: "pass" }),
              year: AVERAGE(null, { result: "fail" }),
            }),
          }),
        ],
      }),
    ],
  });
  const math = await group("Lớp 7A · Toán");
  const table = within(math).getByRole("table");
  expect(
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) => [...r.children].slice(1).map((cell) => cell.textContent)),
  ).toEqual([
    [`AnSố học bạ: ${NUMBER(1)}`, "6,5từ trường cũ", "8,0", "7,8"],
    [`BìnhSố học bạ: ${NUMBER(2)}`, "—", "Đạt", "Chưa đạt"],
  ]);
  expect(math).toHaveTextContent("Giáo viên ghi trên học bạ: Cô Lan");
  expect(math).toHaveTextContent("Bạn ký kết quả môn Toán của những học sinh đã chọn.");
  for (const box of within(math).getAllByRole("checkbox")) expect(box).not.toBeChecked();
  expect(signButton(math)).toBeDisabled();
});

test("a Primary subject teacher sees the level, score and comment they sign", async () => {
  await openSign({
    groups: [
      GROUP({
        class_name: "4A",
        cards: [
          TO_CHECK(1, "An", { subject_result: PRIMARY_SUBJECT(1, "Toán") }),
          TO_CHECK(2, "Bình", {
            subject_result: PRIMARY_SUBJECT(1, "Toán", {
              level: "not_done",
              test: null,
              comment: "",
              carried: true,
            }),
          }),
        ],
      }),
    ],
  });
  const math = await group("Lớp 4A · Toán");
  const table = within(math).getByRole("table", { name: "Kết quả môn Toán" });
  expect(
    within(table)
      .getAllByRole("row")
      .map((r) => [...r.children].slice(1).map((cell) => cell.textContent)),
  ).toEqual([
    ["Học sinh", "Mức đạt được", "Điểm kiểm tra"],
    [`AnSố học bạ: ${NUMBER(1)}`, "Hoàn thành tốt", "9"],
    [],
    [`BìnhSố học bạ: ${NUMBER(2)}từ trường cũ`, "Chưa hoàn thành", "—"],
    [],
  ]);
  // Each comment has its own line under the student, who heads both rows.
  expect(within(table).getByRole("rowheader", { name: /^An/ })).toHaveAttribute(
    "scope",
    "rowgroup",
  );
  expect(within(table).getByRole("cell", { name: "Nhận xét: Tính nhanh" })).toBeInTheDocument();
  expect(within(table).getByRole("cell", { name: "Nhận xét: Không có" })).toBeInTheDocument();
  expect(within(math).getByRole("checkbox", { name: "Chọn học bạ của An" })).toBeEnabled();
});

test("teachers that differ between cards are named at each student", async () => {
  await openSign({
    groups: [
      GROUP({
        cards: [
          TO_CHECK(1, "An"),
          TO_CHECK(2, "Bình", {
            subject_result: SUBJECT_RESULT(1, "Toán", { teachers: ["Thầy Minh"] }),
          }),
        ],
      }),
    ],
  });
  const math = await group("Lớp 7A · Toán");
  expect(within(math).getByRole("rowheader", { name: /^An/ })).toHaveTextContent("Cô Lan");
  expect(within(math).getByRole("rowheader", { name: /^Bình/ })).toHaveTextContent("Thầy Minh");
});

test("Ký sends only the chosen cards, each with the hash of what was shown", async () => {
  const { writes } = await openSign();
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(pick(math, "Bình"));
  const button = within(math).getByRole("button", { name: "Ký 1 học bạ" });
  fireEvent.click(button);
  const status = within(math).getByRole("status");
  await waitFor(() =>
    expect(status).toHaveTextContent("Mở ứng dụng ký số trên điện thoại để xác nhận"),
  );
  expect(writes).toEqual([
    {
      path: "/api/setup/signing-requests/",
      body: { school_class: 5, step: "subject", subject: 1, cards: [{ id: 2, sha256: sha(2) }] },
    },
  ]);
  expect(status).toHaveFocus(); // the button is gone
  expect(within(math).queryByRole("button", { name: /^Ký/ })).not.toBeInTheDocument();
});

test("the whole class is chosen only by saying so", async () => {
  await openSign();
  const math = await group("Lớp 7A · Toán");
  const all = within(math).getByRole("checkbox", { name: "Chọn cả 2 học bạ" });
  fireEvent.click(all);
  expect(pick(math, "An")).toBeChecked();
  expect(within(math).getByRole("button", { name: "Ký 2 học bạ" })).toBeEnabled();
  fireEvent.click(pick(math, "An"));
  expect(all).not.toBeChecked();
  expect(within(math).getByRole("button", { name: "Ký 1 học bạ" })).toBeEnabled();
});

test("a signer of whole cards can choose a card only once its content is shown", async () => {
  const { calls, writes } = await openSign({ me: HOMEROOM, groups: [HOMEROOM_GROUP()] });
  const mine = await group("Lớp 7A · Giáo viên chủ nhiệm");
  expect(mine).toHaveTextContent("Bạn ký toàn bộ nội dung của những học bạ đã chọn.");
  expect(mine).toHaveTextContent("Mở học bạ để xem trước khi chọn.");
  expect(pick(mine, "An")).toBeDisabled();
  expect(within(mine).getByRole("checkbox", { name: "Chọn cả 2 học bạ" })).toBeDisabled();
  expect(count(calls, "report-cards/1/")).toBe(0);

  fireEvent.click(within(mine).getByRole("button", { name: "An" }));
  await within(mine).findByRole("table", { name: "Kết quả các môn của An" });
  expect(pick(mine, "An")).toBeEnabled();
  expect(pick(mine, "An")).not.toBeChecked();
  expect(pick(mine, "Bình")).toBeDisabled();
  expect(within(mine).getByRole("checkbox", { name: "Chọn cả 2 học bạ" })).toBeDisabled();

  fireEvent.click(within(mine).getByRole("button", { name: "Mở tất cả" }));
  await within(mine).findByRole("table", { name: "Kết quả các môn của Bình" });
  fireEvent.click(within(mine).getByRole("checkbox", { name: "Chọn cả 2 học bạ" }));
  fireEvent.click(within(mine).getByRole("button", { name: "Ký 2 học bạ" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({
    school_class: 5,
    step: "homeroom",
    subject: null,
    cards: [
      { id: 1, sha256: sha(1) },
      { id: 2, sha256: sha(2) },
    ],
  });
  expect(count(calls, "report-cards/1/")).toBe(1); // each read is an entry of the card's log
});

test("classes are signed one by one: several stay folded, and no control covers them all", async () => {
  await openSign({
    groups: [GROUP(), GROUP({ school_class: 6, class_name: "7B" })],
  });
  const a = await group("Lớp 7A · Toán");
  const b = await group("Lớp 7B · Toán");
  expect(a).toHaveTextContent("2 học bạ");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(within(b).getByRole("button", { name: "Lớp 7B · Toán" }));
  expect(within(b).getAllByRole("checkbox")).toHaveLength(3);
  expect(within(a).queryByRole("checkbox")).not.toBeInTheDocument();
});

test("a waiting request is read every few seconds until it is signed, and its class then leaves", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls, server } = await openSign();
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(pick(math, "An"));
  fireEvent.click(signButton(math));
  const status = within(math).getByRole("status");
  await waitFor(() => expect(status).toHaveTextContent("Đang chờ bạn xác nhận"));
  const reads = () => count(calls, "signing-requests/70/");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  const before = reads();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(reads()).toBe(before);
  await act(() => vi.advanceTimersByTimeAsync(7000));
  expect(reads()).toBeGreaterThan(before);
  server.status = "signed";
  server.groups = [];
  await act(() => vi.advanceTimersByTimeAsync(5000));
  // The list no longer has the class, yet what became of the request is still said.
  await waitFor(() => expect(status).toHaveTextContent("Đã ký xong các học bạ trong yêu cầu."));
  const ended = reads();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(reads()).toBe(ended);
  expect(status).toHaveTextContent("Đã ký xong");
  expect(within(math).queryByRole("button", { name: /^Ký/ })).not.toBeInTheDocument();
});

const NOT_DONE =
  "Yêu cầu ký không hoàn tất. Học bạ hoặc quyền ký có thể đã thay đổi, hoặc dịch vụ ký số gặp lỗi.";

test.each([
  [
    "refused",
    "Yêu cầu ký đã bị từ chối trên điện thoại. Không học bạ nào trong yêu cầu này được ký.",
  ],
  ["expired", NOT_DONE],
  ["failed", NOT_DONE],
])(
  "a request that ends %s says it, and Ký lại asks again for the same cards",
  async (end, words) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server, writes } = await openSign();
    const math = await group("Lớp 7A · Toán");
    fireEvent.click(pick(math, "An"));
    fireEvent.click(signButton(math));
    await waitFor(() => expect(within(math).getByRole("status")).toHaveTextContent("Đang chờ"));
    server.status = end;
    server.groups = [GROUP()];
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await waitFor(() => expect(within(math).getByRole("status")).toHaveTextContent(words));
    const again = await within(math).findByRole("button", { name: "Ký lại 1 học bạ" });
    expect(pick(math, "An")).toBeChecked();
    expect(pick(math, "Bình")).not.toBeChecked();
    fireEvent.click(again);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
  },
);

test.each([
  ["refused", ["An", "Bình"]],
  ["signed", ["Bình"]],
])(
  "a request that ends %s reads no opened card again: each read is an entry of its log",
  async (end, left) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls, server } = await openSign({ me: HOMEROOM, groups: [HOMEROOM_GROUP()] });
    const mine = await group("Lớp 7A · Giáo viên chủ nhiệm");
    fireEvent.click(within(mine).getByRole("button", { name: "Mở tất cả" }));
    await within(mine).findByRole("table", { name: "Kết quả các môn của Bình" });
    fireEvent.click(pick(mine, "An"));
    fireEvent.click(signButton(mine));
    await waitFor(() => expect(within(mine).getByRole("status")).toHaveTextContent("Đang chờ"));
    server.status = end;
    server.groups = [
      HOMEROOM_GROUP({ cards: [WHOLE(1, "An"), WHOLE(2, "Bình")].slice(2 - left.length) }),
    ];
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await within(mine).findByRole("table", { name: "Kết quả các môn của Bình" });
    // Back from the signing app on the same phone.
    fireEvent(document, new Event("visibilitychange", { bubbles: true }));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(count(calls, "report-cards/1/")).toBe(1);
    expect(count(calls, "report-cards/2/")).toBe(1);
  },
);

test("a request left waiting is taken up again on return, and not read while away", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls, server } = await openSign({ groups: [GROUP({ waiting: 70, cards: [] })] });
  const math = await group("Lớp 7A · Toán");
  await waitFor(() =>
    expect(within(math).getByRole("status")).toHaveTextContent("Đang chờ bạn xác nhận"),
  );
  fireEvent.click(screen.getByRole("link", { name: "Hôm nay" }));
  await screen.findByRole("heading", { name: "Hôm nay" });
  const left = count(calls, "signing-requests/70/");
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(count(calls, "signing-requests/70/")).toBe(left);
  fireEvent.click(await screen.findByRole("link", { name: "Mở để ký" }));
  const back = await group("Lớp 7A · Toán");
  server.status = "refused";
  server.groups = [GROUP()];
  await act(() => vi.advanceTimersByTimeAsync(6000));
  await waitFor(() => expect(within(back).getByRole("status")).toHaveTextContent("từ chối"));
});

test("cards that changed are shown anew and must be chosen again", async () => {
  await openSign({
    ask: (server) => {
      server.groups = [
        GROUP({
          cards: [
            TO_CHECK(1, "An"),
            TO_CHECK(3, "Bình", {
              subject_result: SUBJECT_RESULT(1, "Toán", { year: AVERAGE("9.9") }),
            }),
          ],
        }),
      ];
      return { status: 400, body: { cards: ["changed"] } };
    },
  });
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(within(math).getByRole("checkbox", { name: "Chọn cả 2 học bạ" }));
  fireEvent.click(signButton(math));
  expect(await within(math).findByRole("alert")).toHaveTextContent(
    "Học bạ đã thay đổi từ lúc bạn mở trang. Xem lại rồi ký.",
  );
  await within(math).findByText("9,9");
  expect(pick(math, "Bình")).not.toBeChecked();
  expect(within(math).getByRole("button", { name: "Ký 1 học bạ" })).toBeInTheDocument();
});

test("a card whose hash moved under the signer is no longer chosen", async () => {
  const { server, queryClient } = await openSign();
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(pick(math, "An"));
  server.groups = [GROUP({ cards: [TO_CHECK(1, "An", { sha256: sha(8) }), TO_CHECK(2, "Bình")] })];
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(pick(math, "An")).not.toBeChecked());
  expect(signButton(math)).toBeDisabled();
});

test.each([
  [400, { status: ["no_credential"] }, "Bạn chưa có tài khoản ký số. Nhập ở đầu trang rồi ký."],
  [400, { status: ["already_waiting"] }, /đang chờ ở một yêu cầu ký khác/],
  [400, { constraint: ["signingrequest_x"] }, /quy định của hệ thống/],
  [403, { detail: "You do not have permission to perform this action." }, /không còn quyền/],
  [409, { status: ["no_provider"] }, "Trường chưa kết nối dịch vụ ký số nên chưa ký được."],
  [500, undefined, /Không kết nối được máy chủ/],
])("a signing refused with %i %j says it in words", async (status, body, words) => {
  await openSign({ ask: () => ({ status, body }) });
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(pick(math, "An"));
  fireEvent.click(signButton(math));
  expect(await within(math).findByRole("alert")).toHaveTextContent(words);
  expect(pick(math, "An")).toBeChecked(); // nothing was asked: the choice stays
});

test.each([
  [400, { cards: ["changed"] }, /đã thay đổi từ lúc bạn mở trang/],
  [400, { status: ["already_waiting"] }, /đang chờ ở một yêu cầu ký khác/],
  [403, { detail: "You do not have permission to perform this action." }, /không còn quyền/],
])(
  "a refusal (%i %j) is still said when the list no longer has the class",
  async (status, body, words) => {
    const { calls } = await openSign({
      ask: (server) => {
        server.groups = [];
        return { status, body };
      },
    });
    const math = await group("Lớp 7A · Toán");
    fireEvent.click(pick(math, "An"));
    fireEvent.click(signButton(math));
    await waitFor(() => expect(count(calls, "report-cards/to-sign/")).toBe(2));
    const said = await screen.findByRole("alert");
    expect(said).toHaveTextContent(words);
    expect(said).toHaveTextContent("Hiện không còn học bạ nào ở đây để bạn ký.");
    expect(screen.queryByText("Không có học bạ nào đang chờ bạn ký.")).not.toBeInTheDocument();
    expect(said.parentElement).toHaveFocus(); // the button is gone
  },
);

test("a refusal about a request still waiting is dropped once that request ends", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { server } = await openSign({
    ask: (server) => {
      server.groups = [GROUP({ waiting: 71, cards: [] })]; // asked from another tab
      return { status: 400, body: { status: ["already_waiting"] } };
    },
  });
  const math = await group("Lớp 7A · Toán");
  fireEvent.click(pick(math, "An"));
  fireEvent.click(signButton(math));
  const status = within(math).getByRole("status");
  await waitFor(() => expect(status).toHaveTextContent("Đang chờ bạn xác nhận"));
  expect(within(math).getByRole("alert")).toHaveTextContent("yêu cầu ký khác");
  server.ended[71] = "signed";
  server.groups = [];
  await act(() => vi.advanceTimersByTimeAsync(6000));
  await waitFor(() => expect(status).toHaveTextContent("Đã ký xong"));
  expect(within(math).queryByRole("alert")).not.toBeInTheDocument();
});

test("a refused signing request is said before the list is read again", async () => {
  await openSign({ ask: () => ({ status: 500 }) });
  const section = await group("Lớp 7A · Toán");
  fireEvent.click(pick(section, "An"));
  stallReads();
  fireEvent.click(signButton(section));
  expect(await within(section).findByRole("alert")).toHaveTextContent(
    "Không kết nối được máy chủ.",
  );
});

test("a card folded while it loads stays open: no card is chosen unseen", async () => {
  let answer = () => {};
  const hold = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await openSign({ me: HOMEROOM, groups: [HOMEROOM_GROUP()], hold });
  const mine = await group("Lớp 7A · Giáo viên chủ nhiệm");
  const an = within(mine).getByRole("button", { name: "An" });
  fireEvent.click(an);
  fireEvent.click(an); // folds nothing: there is nothing to fold yet
  expect(an).toHaveAttribute("aria-expanded", "true");
  await act(async () => answer());
  await within(mine).findByRole("table", { name: "Kết quả các môn của An" });
  expect(pick(mine, "An")).toBeEnabled();
  fireEvent.click(an); // shown now, so it folds, and what was seen can still be chosen
  expect(within(mine).queryByRole("table")).not.toBeInTheDocument();
  expect(pick(mine, "An")).toBeEnabled();
});

test("Mở tất cả leaves the keyboard on the first card", async () => {
  await openSign({ me: HOMEROOM, groups: [HOMEROOM_GROUP()] });
  const mine = await group("Lớp 7A · Giáo viên chủ nhiệm");
  const all = within(mine).getByRole("button", { name: "Mở tất cả" });
  all.focus();
  fireEvent.click(all);
  await within(mine).findByRole("table", { name: "Kết quả các môn của Bình" });
  expect(all).not.toBeInTheDocument();
  expect(within(mine).getByRole("button", { name: "An" })).toHaveFocus();
});

test("when the followed request ends, the other one still waiting is taken up", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { server, calls } = await openSign({ groups: [GROUP({ waiting: 71, cards: [] })] });
  const math = await group("Lớp 7A · Toán");
  const status = within(math).getByRole("status");
  await waitFor(() => expect(status).toHaveTextContent("Đang chờ bạn xác nhận"));
  server.ended[71] = "signed";
  server.groups = [GROUP({ waiting: 70, cards: [] })];
  await act(() => vi.advanceTimersByTimeAsync(6000));
  await waitFor(() => expect(count(calls, "signing-requests/70/")).toBeGreaterThan(0));
  expect(status).toHaveTextContent("Yêu cầu trước: Đã ký xong các học bạ trong yêu cầu.");
  expect(status).toHaveTextContent("Đang chờ bạn xác nhận");
  server.ended[70] = "refused";
  server.groups = [GROUP()];
  await act(() => vi.advanceTimersByTimeAsync(6000));
  await waitFor(() => expect(status).toHaveTextContent("từ chối trên điện thoại"));
  expect(status).not.toHaveTextContent("Đang chờ bạn xác nhận");
});

test("a card kept from an earlier step is read anew when opened in the next", async () => {
  const both = member("report_card.sign_class", "report_card.sign_principal");
  const { calls, server, queryClient } = await openSign({
    me: both,
    groups: [HOMEROOM_GROUP()],
  });
  const mine = await group("Lớp 7A · Giáo viên chủ nhiệm");
  fireEvent.click(within(mine).getByRole("button", { name: "An" }));
  await within(mine).findByRole("table", { name: "Kết quả các môn của An" });
  server.groups = [HOMEROOM_GROUP({ step: "principal" })];
  await act(() => queryClient.invalidateQueries({ queryKey: ["report-cards"] }));
  const next = await group("Lớp 7A · Hiệu trưởng hoặc người được ủy quyền");
  expect(count(calls, "report-cards/1/")).toBe(1);
  fireEvent.click(await within(next).findByRole("button", { name: "An" }));
  await waitFor(() => expect(count(calls, "report-cards/1/")).toBe(2));
});

test("the School's step without the School's account points at that account", async () => {
  await openSign({
    me: PRINCIPAL,
    groups: [HOMEROOM_GROUP({ step: "school", cards: [WHOLE(1, "An")] })],
    schoolAccount: null,
    ask: () => ({ status: 400, body: { status: ["no_credential"] } }),
  });
  const school = await group("Lớp 7A · Chữ ký số của trường");
  fireEvent.click(within(school).getByRole("button", { name: "An" }));
  await waitFor(() => expect(pick(school, "An")).toBeEnabled());
  fireEvent.click(pick(school, "An"));
  fireEvent.click(signButton(school));
  expect(await within(school).findByRole("alert")).toHaveTextContent(
    "Trường chưa có tài khoản ký số. Nhập ở đầu trang rồi ký.",
  );
});

test("a signer enters their account name, never a password", async () => {
  const { writes } = await openSign({ account: null });
  const field = await screen.findByRole("textbox", { name: "Tên tài khoản tại mysign" });
  expect(field).toBeVisible(); // open, as nothing can be signed without it
  expect(screen.getByText(/không ghi mật khẩu hay mã PIN/)).toBeInTheDocument();
  expect(screen.queryByText("Tài khoản ký số của trường")).not.toBeInTheDocument();
  const save = screen.getByRole("button", { name: "Lưu tài khoản" });
  fireEvent.click(save);
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveFocus();
  expect(writes).toHaveLength(0);
  fireEvent.change(field, { target: { value: " lan.nt " } });
  fireEvent.click(save);
  expect(await screen.findByText("Đã lưu tài khoản.")).toBeInTheDocument();
  expect(writes).toEqual([
    { path: "/api/setup/signer-credential/", body: { credential_id: "lan.nt" } },
  ]);
  expect(screen.getByText("lan.nt")).toBeInTheDocument();
});

test("an account another signer has is refused in words", async () => {
  await openSign({
    put: () => ({
      status: 400,
      body: { constraint: ["signercredential_one_signer_per_account"] },
    }),
  });
  fireEvent.click(await screen.findByText("Tài khoản ký số của bạn"));
  const field = screen.getByRole("textbox", { name: "Tên tài khoản tại mysign" });
  expect(field).toHaveValue("lan.nt");
  fireEvent.change(field, { target: { value: "minh.tv" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu tài khoản" }));
  expect(await screen.findByText(/đã có người ký khác dùng/)).toBeInTheDocument();
  expect(field).toHaveAttribute("aria-invalid", "true");
});

test("the principal enters the School's account too, at its own address", async () => {
  const { writes } = await openSign({ me: PRINCIPAL, groups: [], schoolAccount: null });
  const school = (await screen.findByText("Tài khoản ký số của trường")).closest(
    "details",
  ) as HTMLElement;
  fireEvent.change(within(school).getByRole("textbox"), { target: { value: "truong-mau" } });
  fireEvent.click(within(school).getByRole("button", { name: "Lưu tài khoản" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { path: "/api/setup/signer-credential/school/", body: { credential_id: "truong-mau" } },
    ]),
  );
});

test("without a provider the page says so and offers nothing to press", async () => {
  await openSign({ provider: false });
  expect(
    await screen.findByText("Trường chưa kết nối dịch vụ ký số nên chưa ký được."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("nothing to sign reads so", async () => {
  await openSign({ groups: [] });
  expect(await screen.findByText("Không có học bạ nào đang chờ bạn ký.")).toBeInTheDocument();
});

test("a member who signs nothing is told so, and no list is asked for", async () => {
  const { calls } = await openSign({ me: member("semester.lock") });
  expect(await screen.findByText("Bạn không có học bạ nào phải ký.")).toBeInTheDocument();
  expect(count(calls, "report-cards/to-sign/")).toBe(0);
});

test.each([
  ["subject teacher", TEACHER, GROUP()],
  ["homeroom teacher", HOMEROOM, HOMEROOM_GROUP()],
  ["principal", PRINCIPAL, HOMEROOM_GROUP({ step: "principal" })],
])("the home of a %s with cards to sign has the ticket", async (_who, me, one) => {
  await openSign({
    me,
    path: "/",
    groups: [one, { ...one, school_class: 6, class_name: "7B", cards: [WHOLE(3, "Chi")] }],
  });
  const inbox = await screen.findByRole("complementary");
  const ticket = (await within(inbox).findByText("Học bạ chờ bạn ký")).closest("article");
  expect(ticket).toHaveTextContent("Lớp 7A, 7B");
  expect(ticket).toHaveTextContent("3 học bạ");
  expect(within(ticket as HTMLElement).getByRole("link", { name: "Mở để ký" })).toHaveAttribute(
    "href",
    "/sign",
  );
});

test.each([
  ["nothing to sign", { groups: [] }],
  ["no provider", { provider: false }],
])("the home has no ticket with %s", async (_what, over) => {
  const { calls } = await openSign({ path: "/", ...over });
  await waitFor(() => expect(count(calls, "report-cards/to-sign/")).toBe(1));
  await screen.findByRole("complementary");
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByText("Học bạ chờ bạn ký")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("the home of a member who signs nothing does not ask for the list", async () => {
  const { calls } = await openSign({ me: member("scores.enter"), path: "/" });
  await screen.findByRole("complementary");
  expect(count(calls, "report-cards/to-sign/")).toBe(0);
});
