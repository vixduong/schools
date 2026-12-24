import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { goOffline, type Reply, renderApp, stallReads } from "./render-app";
import { CARD, DETAIL, member, PRIMARY_SNAPSHOT, SNAPSHOT } from "./report-card-fixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const BOARD = member(
  "report_card.manage",
  "report_card.view:read",
  "report_card.build",
  "semester.lock",
  "conduct.rate:read",
  "traits.rate:read",
);
const HOMEROOM = member("report_card.view:read", "report_card.sign_class");

const LIST = (over: Record<string, unknown> = {}) => ({
  class_name: "7A",
  locked: true,
  can: ["make", "revoke", "download_xml"], // as the principal board is told
  cards: [CARD(1, "An"), CARD(2, "Bình")],
  ...over,
});

/** `/classes/5/report-cards` for `me`. A write is kept and answered by `reply`, which may move
 * `server`; `toSign` answers the signing list. */
async function openCards({
  me = BOARD,
  list = LIST(),
  details = {},
  reply = () => ({ status: 200, body: {} }),
  toSign = { status: 200, body: [] },
  server: before,
  counts = { issued: 1, built: 0, failed: 0 },
  file = () => ({ status: 200, body: "tệp" }),
  hold,
}: {
  hold?: (pathname: string) => Promise<unknown> | void; // a read is answered once this resolves
  counts?: { issued: number; built: number; failed: number } | null; // of the class's files; null: a 500
  file?: () => Reply; // answers a download
  server?: (server: { list: Record<string, unknown> }) => void; // before the list is answered
  me?: ReturnType<typeof member>;
  list?: Record<string, unknown>;
  details?: Record<number, Record<string, unknown>>;
  reply?: (server: {
    list: Record<string, unknown>;
    counts: Record<string, number>;
  }) => Reply | Promise<Reply>;
  toSign?: Reply;
} = {}) {
  const writes: Request[] = [];
  const server = { list, counts: counts as Record<string, number> };
  const app = await renderApp("/classes/5/report-cards", async (r) => {
    const { pathname, search } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/report-cards/to-sign/") return toSign;
    if (!pathname.startsWith("/api/setup/report-cards/")) return undefined;
    if (r.method === "POST") {
      writes.push(r.clone());
      return reply(server);
    }
    before?.(server);
    const counted = server.counts; // as they were when asked
    await hold?.(pathname);
    if (pathname === "/api/setup/report-cards/")
      return search === "?school_class=5" ? { status: 200, body: server.list } : { status: 404 };
    if (pathname === "/api/setup/report-cards/build-files/")
      return search === "?school_class=5" && counted
        ? { status: 200, body: counted }
        : { status: 500 };
    if (pathname.includes("/files/")) return file();
    const id = Number(pathname.split("/").at(-2));
    const card = (server.list.cards as ReturnType<typeof CARD>[]).find((c) => c.id === id);
    return card && { status: 200, body: DETAIL(card, details[id]) };
  });
  return { ...app, writes };
}

const asked = (calls: Request[], path: string) =>
  calls.filter((r) => new URL(r.url).pathname === `/api/setup/report-cards/${path}`).length;
const row = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li") as HTMLElement;
const items = (element: HTMLElement) =>
  within(element)
    .getAllByRole("listitem")
    .map((li) => li.textContent);

test("the chain counts the live cards per step, and names the subjects not signed", async () => {
  const signed = [
    { subject: 1, subject_name: "Toán", signed: true },
    { subject: 2, subject_name: "Thể dục", signed: true },
  ];
  await openCards({
    list: LIST({
      cards: [
        CARD(1, "An"),
        CARD(2, "Bình", { status: "signing_principal", subjects: signed }),
        CARD(3, "Chi", { status: "issued", subjects: signed }),
        CARD(4, "Chi", {
          status: "revoked",
          subjects: signed.map((s) => ({ ...s, signed: false })),
        }),
      ],
    }),
  });
  expect(await screen.findByRole("heading", { name: "Học bạ lớp 7A" })).toBeInTheDocument();
  const chain = screen.getByRole("list", { name: "Các bước ký" });
  const [subjects, homeroom, principal, school] = within(chain).getAllByRole("listitem");
  // Toán is signed on every live card, Thể dục not on An's; the revoked card does not count.
  expect(subjects).toHaveTextContent("Giáo viên bộ môn");
  expect(subjects).toHaveTextContent("1/2 môn đã ký");
  expect(subjects).toHaveTextContent("Chưa ký: Thể dục");
  expect(subjects).toHaveAttribute("aria-current", "step");
  expect(homeroom).toHaveTextContent("Giáo viên chủ nhiệm");
  expect(homeroom).toHaveTextContent("2/3 học bạ đã ký");
  expect(principal).toHaveTextContent("Hiệu trưởng hoặc người được ủy quyền");
  expect(principal).toHaveTextContent("1/3 học bạ đã ký");
  expect(school).toHaveTextContent("Chữ ký số của trường");
  expect(school).toHaveTextContent("1/3 học bạ đã ký");
  for (const step of [homeroom, principal, school])
    expect(step).not.toHaveAttribute("aria-current");
});

test("each student reads the state of their card", async () => {
  const states = {
    signing_subjects: "Chờ giáo viên bộ môn ký",
    signing_homeroom: "Chờ giáo viên chủ nhiệm ký",
    signing_principal: "Chờ hiệu trưởng ký",
    signing_school: "Chờ chữ ký số của trường",
    issued: "Đã phát hành",
    revoked: "Đã thu hồi",
  };
  await openCards({
    list: LIST({
      cards: Object.keys(states).map((status, i) =>
        CARD(i + 1, `Bạn ${i + 1}`, { status, replaces: status === "issued" ? 9 : null }),
      ),
    }),
  });
  for (const [i, words] of Object.values(states).entries())
    expect(await row(`Bạn ${i + 1}`)).toHaveTextContent(words);
  expect(await row("Bạn 1")).toHaveTextContent("1/2 môn đã ký");
  expect(await row("Bạn 2")).not.toHaveTextContent("môn đã ký");
  expect(await row("Bạn 5")).toHaveTextContent("Thay học bạ đã thu hồi");
});

test("a card is read only when opened, and shows every value of the snapshot", async () => {
  const { calls } = await openCards({ me: HOMEROOM, list: LIST({ can: [] }) });
  const an = await row("An");
  expect(asked(calls, "1/")).toBe(0); // every read is an entry of the card's log
  const toggle = within(an).getByRole("button", { name: "An" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  const table = await within(an).findByRole("table", { name: "Kết quả các môn của An" });
  expect(
    within(table)
      .getAllByRole("row")
      .map((r) => [...r.children].map((cell) => cell.textContent)),
  ).toEqual([
    ["Môn", "HK I", "HK II", "Cả năm"],
    ["ToánCô Lan", "6,5từ trường cũ", "8,0", "7,8"],
    ["Thể dụcChưa ghi giáo viên", "—", "Đạt", "Chưa đạt"],
  ]);
  const found = (name: string) =>
    Object.fromEntries(
      within(within(an).getByRole("group", { name }))
        .getAllByRole("term")
        .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
    );
  expect(found("Học sinh")).toEqual({
    "Họ và tên": "An",
    "Ngày sinh": "09/03/2014",
    "Giới tính": "Nữ",
    "Mã học sinh": "0123456789",
    "Số định danh": "Chưa có",
  });
  expect(found("Học bạ")).toEqual({
    Số: "00000000-0000-4000-8000-000000000001",
    Trường: "THCS Mẫu",
    "Năm học": "2026-2027",
    Lớp: "7A",
    "Chủ nhiệm": "Thầy Nam, Cô Mai",
    "Quy định": "Thông tư 22/2021/TT-BGDĐT (20/07/2021) (bản 3)",
  });
  expect(found("Học kỳ I")).toEqual({
    "Học tập": "Không học học kỳ này ở trường",
    "Rèn luyện": "Đạt (từ trường cũ)",
    "Nhận xét": "Cần cố gắng",
  });
  expect(found("Học kỳ II")).toEqual({
    "Học tập": "Kháđã điều chỉnh lên một mức (Điều 9.3)",
    "Rèn luyện": "Tốt",
    "Nhận xét": "Tiến bộ rõ",
  });
  expect(found("Cả năm")).toEqual({
    "Học tập": "Khá",
    "Rèn luyện": "Tốt",
    "Số buổi nghỉ": "4",
    "Kết quả": "Được lên lớp",
    "Danh hiệu": "Học sinh Giỏi",
  });
  expect(an).toHaveTextContent("Chưa có chữ ký nào.");
  expect(within(an).queryByText(/Lịch sử/)).not.toBeInTheDocument(); // no `events` for them
  expect(asked(calls, "1/")).toBe(1);
  window.dispatchEvent(new Event("visibilitychange"));
  fireEvent.focus(window);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked(calls, "1/")).toBe(1); // coming back to the tab is no read
});

test("a Primary card shows every value of its snapshot", async () => {
  await openCards({
    me: HOMEROOM,
    list: LIST({ can: [] }),
    details: { 1: { snapshot: PRIMARY_SNAPSHOT("An") } },
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  const table = await within(an).findByRole("table", { name: "Kết quả các môn của An" });
  expect(
    within(table)
      .getAllByRole("row")
      .map((r) => [...r.children].map((cell) => cell.textContent)),
  ).toEqual([
    ["Môn", "Mức đạt được", "Điểm kiểm tra"],
    ["ToánCô Lan", "Hoàn thành tốt", "9"],
    ["Nhận xét: Tính nhanh"],
    ["Đạo đứcChưa ghi giáo viêntừ trường cũ", "Hoàn thành", "—"],
    ["Nhận xét: Không có"],
  ]);
  const found = (name: string) =>
    Object.fromEntries(
      within(within(an).getByRole("group", { name }))
        .getAllByRole("term")
        .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
    );
  expect(found("Học bạ")).toMatchObject({
    Lớp: "4A",
    "Quy định": "Thông tư 27/2020/TT-BGDĐT, sửa đổi bởi 89/2026 (bản 4)",
  });
  expect(found("Học sinh")["Họ và tên"]).toBe("An");
  expect(found("Phẩm chất")).toEqual({ "Yêu nước": "Tốt" });
  expect(found("Năng lực chung")).toEqual({ "Tự chủ và tự học": "Đạt" });
  expect(found("Năng lực đặc thù")).toEqual({ "Ngôn ngữ": "Cần cố gắng" });
  expect(found("Nhận xét")).toEqual({ "Phẩm chất": "Lễ phép", "Năng lực": "Không có" });
  // These two comments keep their lines, as a subject's does.
  const comments = within(an).getByRole("group", { name: "Nhận xét" });
  expect(comments.querySelectorAll("dd > .whitespace-pre-line")).toHaveLength(2);
  // A subject heads its comment's row too.
  expect(within(table).getByRole("rowheader", { name: /^Toán/ })).toHaveAttribute(
    "scope",
    "rowgroup",
  );
  expect(found("Cả năm")).toEqual({
    "Xếp loại": "Hoàn thành tốt",
    "Số buổi nghỉ": "0",
    "Kết quả": "Được lên lớp",
    "Danh hiệu": "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
  });
  expect(within(an).queryByRole("group", { name: /Học kỳ/ })).not.toBeInTheDocument();
});

test("an opened card lists its signatures and its history with the reason", async () => {
  const event = (id: number, kind: string, over = {}) => ({
    id,
    kind,
    by_name: "Thầy Hiệu",
    at: "2027-06-01T03:00:00Z",
    reason: "",
    purpose: "",
    recipient: "",
    ...over,
  });
  await openCards({
    list: LIST({ cards: [CARD(1, "An", { status: "revoked" })] }),
    details: {
      1: {
        signatures: [
          {
            step: "subject",
            subject: 1,
            subject_name: "Toán",
            signer_name: "Cô Lan",
            signed_at: "2027-06-01T03:00:00Z",
          },
          {
            step: "homeroom",
            subject: null,
            subject_name: null,
            signer_name: "Thầy Nam",
            signed_at: "2027-06-02T03:00:00Z",
          },
        ],
        events: [
          event(1, "made"),
          event(2, "issued"),
          event(3, "viewed"),
          event(4, "copy_issued", { purpose: "Chuyển trường", recipient: "Phụ huynh" }),
          event(5, "revoked", { reason: "Sai điểm Toán" }),
        ],
      },
    },
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  const signatures = await within(an).findByRole("list", { name: "Chữ ký" });
  expect(items(signatures)).toEqual([
    expect.stringMatching(/^Giáo viên bộ môn, Toán · Cô Lan, .*01\/06\/2027$/),
    expect.stringMatching(/^Giáo viên chủ nhiệm · Thầy Nam, .*02\/06\/2027$/),
  ]);
  fireEvent.click(within(an).getByText("Lịch sử (5)"));
  expect(items(within(an).getByRole("list", { name: "Lịch sử" }))).toEqual([
    expect.stringMatching(/^Lập · Thầy Hiệu/),
    expect.stringMatching(/^Phát hành · Thầy Hiệu/),
    expect.stringMatching(/^Xem · Thầy Hiệu/),
    expect.stringMatching(/^Cấp bản sao · .*Chuyển trường · Phụ huynh$/),
    expect.stringMatching(/^Thu hồi · .*Sai điểm Toán$/),
  ]);
  // A revoked card cannot be revoked again.
  expect(within(an).queryByRole("button", { name: /Thu hồi/ })).not.toBeInTheDocument();
});

test("a card that does not load says so in its row", async () => {
  await openCards({ details: {} });
  const list = await row("An");
  vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
  fireEvent.click(within(list).getByRole("button", { name: "An" }));
  expect(await within(list).findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent(
    "Không mở được học bạ",
  );
}, 15_000);

test("Lập học bạ asks first, then says how many were made and who has none, and why", async () => {
  const left = (id: number, name: string, reason: string, over = {}) => ({
    id,
    name,
    reason,
    learning: {},
    conduct: {},
    ...over,
  });
  const { writes } = await openCards({
    list: LIST({ cards: [CARD(1, "An")] }),
    reply: (server) => {
      server.list = LIST();
      return {
        status: 200,
        body: {
          ...server.list,
          not_made: [
            left(3, "Chi", "learning"),
            left(4, "Dũng", "conduct"),
            left(5, "Em", "rules"),
            left(6, "Giang", "first_semester_open"),
            left(7, "Hà", "card_in_other_class", { card_class: "7B" }),
          ],
        },
      };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lập học bạ" }));
  const dialog = await screen.findByRole("dialog", { name: "Lập học bạ lớp 7A?" });
  expect(dialog).toHaveTextContent("không mở khóa được");
  expect(writes).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Lập học bạ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(new URL(writes[0]?.url ?? "").pathname).toBe("/api/setup/report-cards/make/");
  expect(await writes[0]?.json()).toEqual({ school_class: 5 });
  // The answer does not say which cards this call made: another person's are in it too.
  expect(screen.getByRole("status")).toHaveTextContent(/^Đã lập học bạ\.$/);
  expect(items(screen.getByRole("list", { name: "Chưa lập được học bạ" }))).toEqual([
    "Chi: Chưa có kết quả học tập cả năm",
    "Dũng: Chưa có kết quả rèn luyện cả năm",
    "Em: Quy định đánh giá chưa đủ để xét lên lớp hoặc danh hiệu",
    "Giang: Học kỳ I chưa khóa ở lớp học sinh học khi đó",
    "Hà: Đang có học bạ ở lớp 7B; thu hồi học bạ đó trước",
  ]);
  expect(await row("Bình")).toBeInTheDocument();
});

const UNDECIDED = "2 học sinh Hoàn thành tốt chưa được xét danh hiệu Tiêu biểu";

/** A Primary class whose first answer asks about the awards; the next one is `then`. */
async function openUndecided(then: Reply | "made" = "made") {
  let answers = 0;
  const primary = (cards: unknown, undecided_awards: unknown[] = []) => ({
    status: 200,
    body: {
      ...LIST({ class_name: "4A", cards }),
      not_made: [{ id: 104, name: "Dũng", reason: "rating", year: {} }],
      undecided_awards,
    },
  });
  const app = await openCards({
    list: LIST({ class_name: "4A", cards: [] }),
    reply: (server) => {
      if (answers++ === 0)
        return primary(
          [],
          [
            { id: 101, name: "An" },
            { id: 103, name: "Chi" },
          ],
        );
      if (then !== "made") return then;
      server.list = LIST({ class_name: "4A" });
      return primary(server.list.cards);
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lập học bạ" }));
  const confirm = await screen.findByRole("dialog", { name: "Lập học bạ lớp 4A?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Lập học bạ" }));
  return { ...app, dialog: await screen.findByRole("dialog", { name: UNDECIDED }) };
}

test("awards nobody decided are asked about, then the cards are made", async () => {
  const { writes, dialog } = await openUndecided();
  expect(items(within(dialog).getByRole("list", { name: "Chưa xét danh hiệu" }))).toEqual([
    "An",
    "Chi",
  ]);
  expect(items(within(dialog).getByRole("list", { name: "Chưa lập được học bạ" }))).toEqual([
    "Dũng: Chưa có xếp loại cả năm",
  ]);
  expect(within(dialog).getByRole("link", { name: "Xem kết quả lớp" })).toHaveAttribute(
    "href",
    "/classes/5/results",
  );
  // The question takes the focus, so that a repeated Enter does not answer it unread.
  await waitFor(() => expect(document.activeElement).toHaveTextContent("Chưa lập học bạ nào"));
  // The board cannot give the award itself.
  expect(dialog).toHaveTextContent("Giáo viên chủ nhiệm đề nghị danh hiệu ở kết quả lớp.");
  expect(screen.queryByText("Không có học bạ nào được lập thêm.")).not.toBeInTheDocument();
  expect(writes).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Vẫn lập học bạ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await writes[1]?.json()).toEqual({ school_class: 5, awards_checked: [101, 103] });
  expect(screen.getByRole("status")).toHaveTextContent(/^Đã lập học bạ\.$/);
  expect(await row("Bình")).toBeInTheDocument();
});

test("the question about awards can be left: nothing more is sent", async () => {
  const { writes, dialog } = await openUndecided();
  fireEvent.click(within(dialog).getByRole("button", { name: "Hủy" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes).toHaveLength(1);
  expect(items(screen.getByRole("list", { name: "Chưa lập được học bạ" }))).toEqual([
    "Dũng: Chưa có xếp loại cả năm",
  ]);
  expect(screen.queryByText(/được lập thêm|Đã lập học bạ/)).not.toBeInTheDocument();
  // Asked again, it starts over.
  fireEvent.click(screen.getByRole("button", { name: "Lập học bạ" }));
  expect(await screen.findByRole("dialog", { name: "Lập học bạ lớp 4A?" })).toBeInTheDocument();
});

test("a failed second request stays on the question and says so", async () => {
  const { dialog } = await openUndecided({ status: 400, body: { status: ["semester_open"] } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Vẫn lập học bạ" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/chưa khóa/);
  expect(screen.getByRole("dialog", { name: UNDECIDED })).toBe(dialog);
  // Who got no card for another reason is still named, there and then on the page.
  const why = ["Dũng: Chưa có xếp loại cả năm"];
  expect(items(within(dialog).getByRole("list", { name: "Chưa lập được học bạ" }))).toEqual(why);
  fireEvent.click(within(dialog).getByRole("button", { name: "Hủy" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(items(screen.getByRole("list", { name: "Chưa lập được học bạ" }))).toEqual(why);
});

test("an award left undecided meanwhile is asked about, with the new list", async () => {
  const undecided_awards = [
    { id: 101, name: "An" },
    { id: 103, name: "Chi" },
    { id: 105, name: "Em" },
  ];
  const { writes, dialog } = await openUndecided({
    status: 200,
    body: { ...LIST({ class_name: "4A", cards: [] }), not_made: [], undecided_awards },
  });
  const go = within(dialog).getByRole("button", { name: "Vẫn lập học bạ" });
  go.focus();
  fireEvent.click(go);
  const again = await screen.findByRole("dialog", { name: UNDECIDED.replace("2", "3") });
  expect(items(within(again).getByRole("list", { name: "Chưa xét danh hiệu" }))).toEqual([
    "An",
    "Chi",
    "Em",
  ]);
  // The new list is not answered unread either.
  await waitFor(() => expect(document.activeElement).toHaveTextContent("Chưa lập học bạ nào"));
  fireEvent.click(within(again).getByRole("button", { name: "Vẫn lập học bạ" }));
  await waitFor(() => expect(writes).toHaveLength(3));
  expect(await writes[2]?.json()).toEqual({ school_class: 5, awards_checked: [101, 103, 105] });
});

test.each([
  [{ status: ["term_running"] }, /ngày cuối của học kỳ/],
  [{ status: ["semester_open"] }, /chưa khóa/],
  [{ constraint: ["reportcard_term_over"] }, /quy định của hệ thống/],
])("a make refused with %j says it in words", async (body, words) => {
  await openCards({ reply: () => ({ status: 400, body }) });
  fireEvent.click(await screen.findByRole("button", { name: "Lập học bạ" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Lập học bạ" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

test("before the lock the board is told what to do, with the way there", async () => {
  await openCards({ list: LIST({ locked: false, can: ["revoke"], cards: [] }) });
  expect(await screen.findByText(/Khóa học kỳ cuối của năm học/)).toBeInTheDocument();
  expect(screen.getByText("Lớp chưa có học bạ nào.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lập học bạ" })).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Các bước ký" })).not.toBeInTheDocument();
});

test("a locked class before the term's last day says from when", async () => {
  await openCards({ list: LIST({ can: ["revoke"], cards: [] }) });
  expect(await screen.findByText(/từ ngày cuối của học kỳ/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lập học bạ" })).not.toBeInTheDocument();
});

test("Thu hồi needs a reason, sends it, and gives the focus back to the student", async () => {
  const { writes, calls } = await openCards({
    reply: (server) => {
      const card = CARD(1, "An", { status: "revoked" });
      server.list = LIST({ cards: [card, CARD(2, "Bình")] });
      return { status: 200, body: card };
    },
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  const revoke = await within(an).findByRole("button", { name: "Thu hồi học bạ của An" });
  expect(revoke.className).toContain("border-destructive");
  fireEvent.click(revoke);
  const dialog = await screen.findByRole("dialog", { name: "Thu hồi học bạ của An?" });
  const confirm = within(dialog).getByRole("button", { name: "Thu hồi" });
  fireEvent.click(confirm);
  const field = within(dialog).getByRole("textbox", { name: "Lý do thu hồi" });
  expect(field).toHaveFocus();
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(within(dialog).getByText("Cần ghi lý do thu hồi.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fireEvent.change(field, { target: { value: " Sai điểm " } });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(new URL(writes[0]?.url ?? "").pathname).toBe("/api/setup/report-cards/1/revoke/");
  expect(await writes[0]?.json()).toEqual({ reason: "Sai điểm" });
  await waitFor(() => expect(an).toHaveTextContent("Đã thu hồi"));
  await waitFor(() => expect(within(an).getByRole("button", { name: "An" })).toHaveFocus());
  await waitFor(() => expect(asked(calls, "1/")).toBe(2)); // its history has the reason now
});

test.each([
  [{ status: ["wrong_state"] }, /đã thu hồi trước đó/],
  [{ reason: ["too_long"] }, /tối đa 500 ký tự/],
])("a revoke refused with %j says it in words", async (body, words) => {
  await openCards({ reply: () => ({ status: 400, body }) });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  fireEvent.click(await within(an).findByRole("button", { name: "Thu hồi học bạ của An" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Sai" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Thu hồi" }));
  expect(await within(dialog).findByText(words)).toBeInTheDocument();
});

test("a second board member's revoke reads why it was refused, over a fresh history", async () => {
  const { calls } = await openCards({
    reply: (server) => {
      // Another revoked it first.
      server.list = LIST({ cards: [CARD(1, "An", { status: "revoked" }), CARD(2, "Bình")] });
      return { status: 400, body: { status: ["wrong_state"] } };
    },
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  fireEvent.click(await within(an).findByRole("button", { name: "Thu hồi học bạ của An" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Sai" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Thu hồi" }));
  await waitFor(() => expect(an).toHaveTextContent("Đã thu hồi"));
  await waitFor(() => expect(asked(calls, "1/")).toBe(2));
  expect(dialog).toHaveTextContent("Học bạ này đã thu hồi trước đó.");
  expect(within(dialog).getByRole("button", { name: "Thu hồi" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Hủy" }));
  await waitFor(() => expect(within(an).getByRole("button", { name: "An" })).toHaveFocus());
  expect(within(an).queryByRole("button", { name: /Thu hồi/ })).not.toBeInTheDocument();
});

const CHANGED_SINCE = "Học bạ có thay đổi, mở lại để xem.";

test.each([
  ["status", { status: "signing_homeroom" }],
  [
    "signed subjects",
    {
      subjects: [
        { subject: 1, subject_name: "Toán", signed: true },
        { subject: 2, subject_name: "Thể dục", signed: true },
      ],
    },
  ],
])("an opened card whose row's %s moved says so, and is read on reopening", async (_what, over) => {
  let moved = false;
  const { calls, queryClient } = await openCards({
    reply: () => ({ status: 404 }),
    list: LIST(),
    server: (server) => {
      if (moved) server.list = LIST({ cards: [CARD(1, "An", over), CARD(2, "Bình")] });
    },
  });
  const an = await row("An");
  const toggle = within(an).getByRole("button", { name: "An" });
  fireEvent.click(toggle);
  await within(an).findByRole("table");
  expect(an).not.toHaveTextContent(CHANGED_SINCE);
  moved = true;
  await act(() => queryClient.invalidateQueries({ queryKey: ["report-cards"] }));
  await waitFor(() => expect(an).toHaveTextContent(CHANGED_SINCE));
  expect(asked(calls, "1/")).toBe(1); // no read behind their back
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  await within(an).findByRole("table");
  expect(asked(calls, "1/")).toBe(2);
  expect(an).not.toHaveTextContent(CHANGED_SINCE);
});

test("a copy of the card kept by /sign is read anew when the row has moved on", async () => {
  const { calls, queryClient } = await openCards({
    list: LIST({ cards: [CARD(1, "An", { status: "signing_homeroom" })] }),
  });
  const an = await row("An");
  queryClient.setQueryData(["report-card", 1], DETAIL(CARD(1, "An")));
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  await within(an).findByRole("table");
  expect(asked(calls, "1/")).toBe(1);
  expect(an).not.toHaveTextContent(CHANGED_SINCE);
});

test("a card read newer than its row brings the list up to date", async () => {
  const { calls } = await openCards({ details: { 1: { status: "signing_homeroom" } } });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  await waitFor(() => expect(asked(calls, "")).toBe(2));
});

test("a semester spent leaving the class reads so, not as missing data", async () => {
  const semester = {
    learning: { state: "left", reason: null, level: null, lifted: false },
    conduct: null,
  };
  await openCards({
    details: { 1: { snapshot: SNAPSHOT("An", { semester_1: semester }) } },
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  const first = await within(an).findByRole("group", { name: "Học kỳ I" });
  expect(first).toHaveTextContent("Không xếp loại: đã rời lớp trước cuối học kỳ");
});

test("the homeroom teacher reads only", async () => {
  await openCards({ me: HOMEROOM, list: LIST({ can: [] }) });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "An" }));
  await within(an).findByRole("table");
  expect(screen.queryByRole("button", { name: /Lập học bạ|Thu hồi/ })).not.toBeInTheDocument();
});

test("without a provider a signer reads that, and the rest still works", async () => {
  await openCards({
    me: HOMEROOM,
    list: LIST({ can: [] }),
    toSign: { status: 409, body: { status: ["no_provider"] } },
  });
  expect(
    await screen.findByText("Trường chưa kết nối dịch vụ ký số nên chưa ký được."),
  ).toBeInTheDocument();
  expect(await row("An")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a signer with cards of the class to sign is led to them", async () => {
  await openCards({
    me: HOMEROOM,
    list: LIST({ can: [] }),
    toSign: {
      status: 200,
      body: [
        {
          school_class: 5,
          class_name: "7A",
          step: "homeroom",
          subject: null,
          subject_name: null,
          waiting: null,
          cards: [],
        },
      ],
    },
  });
  expect(await screen.findByRole("link", { name: "Ký học bạ" })).toHaveAttribute("href", "/sign");
});

test("a member who signs nothing does not ask for the signing list", async () => {
  const { calls } = await openCards();
  await row("An");
  expect(asked(calls, "to-sign/")).toBe(0);
});

test("a list that does not load says so", async () => {
  await renderApp("/classes/5/report-cards", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: BOARD };
    if (pathname === "/api/setup/report-cards/") return { status: 500 };
  });
  expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent(
    "Không tải được học bạ của lớp",
  );
}, 15_000);

const RESULTS_PAGE = (me: ReturnType<typeof member>) => (r: Request) => {
  const { pathname } = new URL(r.url);
  if (pathname === "/api/auth/me/") return { status: 200, body: me };
  if (pathname === "/api/setup/conduct/")
    return { status: 200, body: { class_name: "7A", term: 2, terms: [{ id: 2, name: "HK II" }] } };
  if (pathname === "/api/setup/class-results/")
    return {
      status: 200,
      body: { locked: true, is_last_term: true, subjects: [], not_taught: [], students: [] },
    };
};

test("the class results lead to the report cards for a member who may see them", async () => {
  await renderApp("/classes/5/results", RESULTS_PAGE(HOMEROOM));
  expect(await screen.findByRole("link", { name: "Học bạ lớp" })).toHaveAttribute(
    "href",
    "/classes/5/report-cards",
  );
});

test("the class results do not name report cards to a member who may not see them", async () => {
  await renderApp("/classes/5/results", RESULTS_PAGE(member("conduct.rate:read")));
  await screen.findByText("Lớp chưa có học sinh trong học kỳ này.");
  expect(screen.queryByRole("link", { name: "Học bạ lớp" })).not.toBeInTheDocument();
});

// --- the files of the issued cards (slice 1b-7) --------------------------------------------------

const ISSUED = (over: Record<string, unknown> = {}) =>
  LIST({ cards: [CARD(1, "An", { status: "issued" }), CARD(2, "Bình")], ...over });

/** What a press saves: the names the browser was given. */
function saved() {
  const names: string[] = [];
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (this.download) names.push(this.download);
  });
  return names;
}
const downloads = (calls: Request[]) =>
  calls
    .map((r) => new URL(r.url))
    .filter((url) => url.pathname.includes("/files/"))
    .map((url) => url.pathname.replace("/api/setup/report-cards/", "") + url.search);
const BUILD_KEY = ["report-cards", "build", 5];
const NOT_ACCEPTED =
  "Tệp XML là cách chúng tôi tự đọc định dạng học bạ của Bộ Giáo dục và Đào tạo, chưa được Bộ chấp nhận.";

test("issued cards alone offer PDF and XML, and XML says the Ministry does not accept it", async () => {
  await openCards({
    list: LIST({
      cards: [
        CARD(1, "An", { status: "issued" }),
        CARD(2, "Bình", { status: "signing_school" }),
        CARD(3, "Chi", { status: "revoked" }),
      ],
    }),
  });
  const an = await row("An");
  expect(within(an).getByRole("button", { name: "Tải PDF học bạ của An" })).toHaveTextContent(
    "PDF",
  );
  expect(
    within(an).getByRole("button", { name: "Tải XML học bạ của An" }),
  ).toHaveAccessibleDescription(NOT_ACCEPTED);
  expect(an).toHaveTextContent("XML chưa được Bộ chấp nhận");
  expect(screen.getByText(NOT_ACCEPTED)).toBeInTheDocument();
  for (const name of ["Bình", "Chi"])
    expect(within(await row(name)).queryByRole("button", { name: /^Tải/ })).not.toBeInTheDocument();
});

test("a card's files and the class's PDFs are saved under the server's names", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const names = saved();
  const { calls } = await openCards({ list: ISSUED() });
  const an = await row("An");
  for (const [button, name] of [
    ["Tải PDF học bạ của An", "00000000-0000-4000-8000-000000000001.pdf"],
    ["Tải XML học bạ của An", "00000000-0000-4000-8000-000000000001.xml"],
    ["Tải PDF cả lớp", "report-cards-5-pdf.zip"],
  ] as const) {
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(names).toContain(name));
  }
  expect(downloads(calls)).toEqual([
    "1/files/pdf/",
    "1/files/xml/",
    "files/?school_class=5&kind=pdf",
  ]);
  expect(asked(calls, "1/")).toBe(0); // a download opens no card
  expect(within(an).queryByRole("alert")).not.toBeInTheDocument();
  // The bytes as they came, not read as JSON; their address is let go later, not at once.
  for (const [given] of vi.mocked(URL.createObjectURL).mock.calls)
    expect(Object.prototype.toString.call(given)).toBe("[object Blob]");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual(Array(3).fill(["blob:file"]));
});

test("a double press on a download fetches once", async () => {
  const names = saved();
  const { calls } = await openCards({ list: ISSUED() });
  const button = await screen.findByRole("button", { name: "Tải PDF học bạ của An" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
  await waitFor(() => expect(names).not.toEqual([]));
  expect(downloads(calls)).toEqual(["1/files/pdf/"]);
  expect(names).toHaveLength(1);
});

test("a download pressed offline fails at once, and does not run by itself on reconnect", async () => {
  const names = saved();
  await openCards({ list: ISSUED() });
  const an = await row("An");
  const tried = goOffline();
  fireEvent.click(within(an).getByRole("button", { name: "Tải PDF học bạ của An" }));
  expect(await within(an).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  await act(async () => onlineManager.setOnline(true));
  expect(downloads(tried)).toEqual(["1/files/pdf/"]);
  expect(names).toEqual([]);
});

test.each([
  ["Tải PDF học bạ của An", "Chưa có tệp PDF."],
  ["Tải PDF cả lớp", "Lớp chưa có tệp PDF nào."],
])("%s: the alert that there is no file goes once more are built", async (name, words) => {
  let server: { counts: Record<string, number> } | undefined;
  const { queryClient } = await openCards({
    list: ISSUED(),
    server: (given) => {
      server = given as unknown as typeof server;
    },
    file: () => ({ status: 404 }),
  });
  await screen.findByText("0/1 học bạ đã có tệp");
  fireEvent.click(screen.getByRole("button", { name }));
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  const read = () => act(() => queryClient.invalidateQueries({ queryKey: BUILD_KEY }));
  await read(); // nothing new: it stays
  expect(screen.getByRole("alert")).toHaveTextContent(words);
  if (server) server.counts = { issued: 1, built: 1, failed: 0 };
  await read();
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

test("another refusal of a download stays when more files are built", async () => {
  let server: { counts: Record<string, number> } | undefined;
  const { queryClient } = await openCards({
    list: ISSUED(),
    server: (given) => {
      server = given as unknown as typeof server;
    },
    file: () => ({ status: 500 }),
  });
  await screen.findByText("0/1 học bạ đã có tệp");
  fireEvent.click(screen.getByRole("button", { name: "Tải PDF cả lớp" }));
  await screen.findByRole("alert");
  if (server) server.counts = { issued: 1, built: 1, failed: 0 };
  await act(() => queryClient.invalidateQueries({ queryKey: BUILD_KEY }));
  await screen.findByText("1/1 học bạ đã có tệp");
  expect(screen.getByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
});

test.each([
  [BOARD, 404, "Chưa có tệp PDF. Bấm “Tạo tệp”, đợi xong rồi tải."],
  [HOMEROOM, 404, "Chưa có tệp PDF. Ban giám hiệu tạo tệp xong thì bạn tải được."],
  [BOARD, 403, "Bạn không còn quyền với việc này. Tải lại trang để xem."],
  [BOARD, 500, "Không kết nối được máy chủ."],
])("a card's download that fails says why in its row (%#: %i)", async (me, status, words) => {
  const names = saved();
  await openCards({
    me,
    list: ISSUED({ can: [] }),
    file: () => ({
      status,
      body: status === 403 ? { detail: "You do not have permission to perform this action." } : {},
    }),
  });
  const an = await row("An");
  fireEvent.click(within(an).getByRole("button", { name: "Tải PDF học bạ của An" }));
  expect(await within(an).findByRole("alert")).toHaveTextContent(words);
  expect(names).toEqual([]);
});

test("a class with no file to zip says so by the button", async () => {
  await openCards({ list: ISSUED(), file: () => ({ status: 404 }) });
  const button = await screen.findByRole("button", { name: "Tải PDF cả lớp" });
  fireEvent.click(button);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Lớp chưa có tệp PDF nào. Bấm “Tạo tệp”, đợi xong rồi tải.");
  expect(button.parentElement).toContainElement(alert);
});

test.each([
  [{ issued: 38, built: 38, failed: 0 }, "38/38 học bạ đã có tệp"],
  [{ issued: 38, built: 35, failed: 3 }, "35/38 học bạ đã có tệp. 3 học bạ không tạo được tệp."],
])("Tạo tệp is followed until nothing is queued: %j", async (end, words) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const queued = { issued: 38, built: 35, failed: 0 };
  let server: { counts: Record<string, number> } | undefined;
  const { writes, calls } = await openCards({
    list: ISSUED(),
    counts: { issued: 38, built: 35, failed: 3 }, // the last build's: nothing to follow
    reply: (given) => {
      server = given;
      given.counts = queued;
      return { status: 202, body: queued };
    },
  });
  await screen.findByText(/^35\/38/);
  const button = screen.getByRole("button", { name: "Tạo tệp" });
  fireEvent.click(button);
  fireEvent.click(button); // before the screen has drawn the first
  const busy = await screen.findByRole("button", { name: "Đang tạo tệp…" });
  expect(busy).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(busy);
  const progress = screen.getByText(/học bạ đã có tệp/);
  await waitFor(() => expect(progress).toHaveTextContent(/^35\/38 học bạ đã có tệp$/));
  const reads = () => asked(calls, "build-files/") - writes.length;
  const before = reads();
  await act(() => vi.advanceTimersByTimeAsync(11_000));
  expect(reads()).toBeGreaterThan(before);
  if (server) server.counts = end;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await waitFor(() => expect(progress).toHaveTextContent(words));
  const ended = reads();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(reads()).toBe(ended);
  expect(screen.getByRole("button", { name: "Tạo tệp" })).not.toHaveAttribute("aria-disabled");
  expect(writes).toHaveLength(1);
  expect(await writes[0]?.json()).toEqual({ school_class: 5 });
});

test("a build once ended is not taken up again by a card revoked and issued anew", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let server: { counts: Record<string, number> } | undefined;
  const { calls, queryClient } = await openCards({
    list: ISSUED(),
    counts: { issued: 38, built: 12, failed: 0 },
    reply: (given) => {
      server = given;
      return { status: 202, body: given.counts };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Tạo tệp" }));
  await screen.findByRole("button", { name: "Đang tạo tệp…" });
  if (server) server.counts = { issued: 38, built: 38, failed: 0 };
  await act(() => vi.advanceTimersByTimeAsync(5000));
  await screen.findByRole("button", { name: "Tạo tệp" });
  if (server) server.counts = { issued: 38, built: 37, failed: 0 };
  await act(() => queryClient.invalidateQueries({ queryKey: BUILD_KEY }));
  await screen.findByText("37/38 học bạ đã có tệp");
  expect(screen.getByRole("button", { name: "Tạo tệp" })).not.toHaveAttribute("aria-disabled");
  const read = asked(calls, "build-files/");
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(asked(calls, "build-files/")).toBe(read);
});

test("counts refused while a build is followed end the following", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let server: { counts: Record<string, number> | null } | undefined;
  const { calls } = await openCards({
    list: ISSUED(),
    reply: (given) => {
      server = given;
      return { status: 202, body: given.counts };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Tạo tệp" }));
  await screen.findByRole("button", { name: "Đang tạo tệp…" });
  if (server) server.counts = null;
  await act(() => vi.advanceTimersByTimeAsync(20_000)); // the read and its retries
  expect(screen.getByRole("alert")).toHaveTextContent("Không đọc được số tệp đã tạo.");
  expect(screen.getByRole("button", { name: "Tạo tệp" })).not.toHaveAttribute("aria-disabled");
  const read = asked(calls, "build-files/");
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(asked(calls, "build-files/")).toBe(read);
});

test("counts asked for before the build do not replace its answer", async () => {
  let release: (() => void) | undefined;
  let holding = false;
  const queued = { issued: 38, built: 35, failed: 0 };
  const { queryClient, writes } = await openCards({
    list: ISSUED(),
    counts: { issued: 38, built: 35, failed: 3 },
    hold: (pathname) => {
      if (holding && pathname.endsWith("/build-files/"))
        return new Promise<void>((resolve) => {
          release = resolve;
        });
    },
    reply: (given) => {
      given.counts = queued;
      return { status: 202, body: queued };
    },
  });
  await screen.findByText(/^35\/38/);
  holding = true;
  act(() => void queryClient.invalidateQueries({ queryKey: BUILD_KEY }));
  await waitFor(() => expect(release).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Tạo tệp" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await screen.findByRole("button", { name: "Đang tạo tệp…" });
  await act(async () => release?.());
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.getByText(/học bạ đã có tệp/)).toHaveTextContent(/^35\/38 học bạ đã có tệp$/);
  expect(screen.getByRole("button", { name: "Đang tạo tệp…" })).toBeInTheDocument();
});

test.each([
  ["Lập học bạ", "Lập học bạ"],
  ["Thu hồi học bạ của An", "Thu hồi"],
])("a refused %s is said before the list is read again", async (opener, confirm) => {
  await openCards({ reply: () => ({ status: 500 }) });
  if (opener !== "Lập học bạ")
    fireEvent.click(within(await row("An")).getByRole("button", { name: "An" }));
  fireEvent.click(await screen.findByRole("button", { name: opener }));
  const dialog = await screen.findByRole("dialog");
  const reason = within(dialog).queryByRole("textbox");
  if (reason) fireEvent.change(reason, { target: { value: "Sai điểm" } });
  stallReads();
  fireEvent.click(within(dialog).getByRole("button", { name: confirm }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
});

test("a class never built is read once, and no more", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls } = await openCards({ list: ISSUED() });
  expect(await screen.findByText("0/1 học bạ đã có tệp")).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(asked(calls, "build-files/")).toBe(1);
});

test("a build that ends while the tab is hidden shows on return", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let server: { counts: Record<string, number> } | undefined;
  const { calls } = await openCards({
    list: ISSUED(),
    reply: (given) => {
      server = given;
      return { status: 202, body: given.counts };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Tạo tệp" }));
  await screen.findByRole("button", { name: "Đang tạo tệp…" });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(window, new Event("visibilitychange"));
  const left = asked(calls, "build-files/");
  if (server) server.counts = { issued: 1, built: 1, failed: 0 };
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(asked(calls, "build-files/")).toBe(left);
  visibility.mockReturnValue("visible");
  fireEvent(window, new Event("visibilitychange"));
  expect(await screen.findByText("1/1 học bạ đã có tệp")).toBeInTheDocument();
});

test("a build refused says so", async () => {
  await openCards({ list: ISSUED(), reply: () => ({ status: 500 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Tạo tệp" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
});

test("counts that do not load say so", async () => {
  await openCards({ list: ISSUED(), counts: null });
  expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent(
    "Không đọc được số tệp đã tạo.",
  );
}, 15_000);

test("a homeroom teacher downloads, and is neither offered a build nor told its counts", async () => {
  const { calls } = await openCards({ me: HOMEROOM, list: ISSUED({ can: [] }) });
  expect(await screen.findByRole("button", { name: "Tải PDF cả lớp" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Tạo tệp" })).not.toBeInTheDocument();
  expect(screen.queryByText(/đã có tệp/)).not.toBeInTheDocument();
  expect(asked(calls, "build-files/")).toBe(0);
});

test("without download_xml in the list's can, a card offers its PDF alone", async () => {
  // Even to the principal board: the list says who takes the XML, not the role.
  await openCards({ me: BOARD, list: ISSUED({ can: ["make", "revoke"] }) });
  const an = await row("An");
  expect(within(an).getByRole("button", { name: "Tải PDF học bạ của An" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /XML/ })).not.toBeInTheDocument();
  expect(screen.queryByText(/XML/)).not.toBeInTheDocument();
});

test("a class with no issued card has nothing about files", async () => {
  const { calls } = await openCards();
  await row("An");
  expect(screen.queryByRole("button", { name: /tệp|Tải/ })).not.toBeInTheDocument();
  expect(screen.queryByText(NOT_ACCEPTED)).not.toBeInTheDocument();
  expect(asked(calls, "build-files/")).toBe(0);
});

// --- the refusals other screens get because a card holds the year -------------------------------

const LOCKS_PAGE =
  (entry: Record<string, unknown>, refusal?: Record<string, unknown>) => (r: Request) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: BOARD };
    if (pathname === "/api/setup/terms/")
      return {
        status: 200,
        body: [
          { id: 2, school_year: 1, name: "HK II", starts_on: "2000-01-01", ends_on: "2099-12-31" },
        ],
      };
    if (pathname === "/api/setup/school-years/") return { status: 200, body: [] };
    if (r.method === "POST") return { status: 400, body: refusal };
    if (pathname === "/api/setup/semester-locks/")
      return {
        status: 200,
        body: [
          {
            school_class: 5,
            class_name: "7A",
            locked: true,
            closed: false,
            can: ["unlock"],
            unrated: 0,
            subjects: [],
            steps: [],
            ...entry,
          },
        ],
      };
  };

test.each([
  [
    { status: ["report_cards_live"] },
    "Lớp đang có học bạ của năm học này. Thu hồi các học bạ đó trước, rồi mở khóa.",
  ],
  [
    {
      status: ["card_in_other_class"],
      students: [
        { id: 1, name: "An", card_class: "7B" },
        { id: 2, name: "Bình", card_class: "7C" },
      ],
    },
    "Điểm của học kỳ này đang nằm trong học bạ lập ở lớp khác: An (lớp 7B), Bình (lớp 7C). Thu hồi các học bạ đó trước, rồi mở khóa.",
  ],
])("an unlock refused with %j says to revoke first", async (refusal, words) => {
  await renderApp("/semester-locks", LOCKS_PAGE({}, refusal));
  fireEvent.click(await screen.findByRole("button", { name: "Mở khóa lớp 7A" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Sai điểm" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Mở khóa" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
});

test("each secondary class of the lock list leads to its report cards", async () => {
  await renderApp("/semester-locks", LOCKS_PAGE({}));
  expect(await screen.findByRole("link", { name: "Học bạ lớp 7A" })).toHaveAttribute(
    "href",
    "/classes/5/report-cards",
  );
});

test("a Primary class of the lock list leads to its report cards too", async () => {
  await renderApp("/semester-locks", LOCKS_PAGE({ class_name: "4A", level_kind: "primary" }));
  expect(await screen.findByRole("link", { name: "Học bạ lớp 4A" })).toHaveAttribute(
    "href",
    "/classes/5/report-cards",
  );
});

test("an exception of a student with a live card says to revoke it first", async () => {
  await renderApp("/classes/5/conduct", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/")
      return { status: 200, body: member("conduct.rate:read", "conduct.exception") };
    if (pathname === "/api/setup/conduct/exceptions/")
      return { status: 400, body: { constraint: ["conductexception_report_card_open"] } };
    if (pathname === "/api/setup/conduct/")
      return {
        status: 200,
        body: {
          locked: true,
          can_rate: false,
          can_except: true,
          last_term: true,
          class_name: "7A",
          term: 2,
          terms: [{ id: 2, name: "HK II" }],
          students: [
            {
              id: 1,
              name: "An",
              left_on: null,
              rateable: false,
              rating: null,
              first_semester: null,
              year: { level: "fail", state: "final", reason: null, exception: null },
            },
          ],
        },
      };
  });
  fireEvent.click(await screen.findByRole("button", { name: "Xếp loại lại sau rèn luyện hè, An" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "pass" } });
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Đã rèn luyện" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu xếp loại" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Học sinh này đang có học bạ của năm học. Thu hồi học bạ đó trước, rồi xếp loại lại.",
  );
});

test("an attendance sheet held by report cards names the students", async () => {
  const mark = { status: "absent_excused", note: "" };
  await renderApp("/attendance/1/2027-05-20", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: member() };
    if (pathname !== "/api/setup/attendance/1/2027-05-20/") return undefined;
    if (r.method === "PUT")
      return {
        status: 400,
        body: {
          constraint: ["attendancemark_report_card_open"],
          students: { report_card: [12, 13] },
        },
      };
    return {
      status: 200,
      body: {
        entry: 1,
        on: "2027-05-20",
        session: "morning",
        number: 1,
        starts_at: "07:00:00",
        ends_at: "07:45:00",
        class_name: "7A",
        subject_name: "Toán",
        room_name: null,
        can_take: true,
        students: [
          { id: 11, name: "An", mark },
          { id: 12, name: "Bảo", mark },
          { id: 13, name: "Chi", mark },
        ],
      },
    };
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lưu" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa lưu được cả bảng: Bảo, Chi đang có học bạ của năm học nên không đổi được có mặt hay vắng.",
  );
});
