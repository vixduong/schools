import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type ChildActivity, childActivitiesQuery } from "@/api/portal";
import { schoolClock } from "@/lib/timetable";
import { goOffline, ME, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const AN = { id: 11, name: "Nguyễn An", class_name: "7A", left: false };
const BINH = { id: 12, name: "Nguyễn Bình", class_name: "9B", left: false };
const TEXT = "Tôi đồng ý cho con tham gia và tự đưa đón.";
const SHA = "sha-of-the-text";

const may = (action: string, kind: string) => ({
  action,
  scopes: [{ kind, access: "write", once_released: false, students: [11, 12] }],
});
const GUARDIAN = {
  ...ME,
  capabilities: [may("activity.register", "linked"), may("activity.consent", "linked")],
};
const STUDENT = { ...ME, capabilities: [may("activity.register", "self")] };

type Registration = NonNullable<ChildActivity["registration"]>;
const REGISTRATION = (over: Partial<Registration> = {}): Registration => ({
  status: "accepted",
  reason: "",
  queue_place: null,
  consent: "given",
  left: false,
  sessions_present: 0,
  points: 0,
  ...over,
});
const ACTIVITY = (over: Partial<ChildActivity> = {}): ChildActivity => ({
  id: 1,
  title: "Hội trại xuân",
  description: "Mang theo nước uống",
  place: "Sân trường",
  class_name: null,
  status: "open",
  cancel_reason: "",
  capacity: 20,
  places_left: 2,
  registers_until: "2099-01-05",
  needs_consent: true,
  consent_text: TEXT,
  consent_text_sha256: SHA,
  sessions: [{ id: 1, on: "2099-01-09", starts_at: "08:00:00", ends_at: "11:00:00" }],
  registration: null,
  ...over,
});

type Post = { path: string; body: unknown };

/** The portal on lists the test can change; `answer` replies to a write. */
function family(
  lists: Record<number, ChildActivity[]>,
  {
    me = GUARDIAN as unknown,
    answer = (() => ({ status: 200, body: {} })) as (post: Post) => {
      status: number;
      body: unknown;
    },
  } = {},
) {
  const posts: Post[] = [];
  const handler = async (r: Request) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/portal/children/") return { status: 200, body: [AN, BINH] };
    const child = Number(pathname.match(/children\/(\d+)\/activities\/$/)?.[1]);
    if (child) return { status: 200, body: lists[child] ?? [] };
    if (r.method === "POST") {
      const text = await r.clone().text();
      const post = { path: pathname, body: text ? JSON.parse(text) : undefined };
      posts.push(post);
      const reply = answer(post);
      const saved = reply.body as ChildActivity; // the list says it from then on
      const of = Number(pathname.match(/children\/(\d+)\//)?.[1]);
      if (reply.status === 200)
        lists[of] = (lists[of] ?? []).map((a) => (a.id === saved.id ? saved : a));
      return reply;
    }
  };
  return { handler, posts };
}

const block = () => screen.findByRole("region", { name: "Hoạt động" });
const item = async (title = "Hội trại xuân") => {
  const heading = await within(await block()).findByRole("heading", { name: title });
  return heading.closest("li") as HTMLElement;
};

test("an open activity says where, when, until when and how many places are left", async () => {
  await renderApp("/guardian", family({ 11: [ACTIVITY()] }).handler);
  const found = await item();
  // The family's list does not say of which Grades it is, so it does not say "Toàn trường".
  expect(found).not.toHaveTextContent("Toàn trường");
  expect(found).toHaveTextContent("Sân trường");
  expect(found).toHaveTextContent("09/01/2099, 08:00–11:00");
  expect(found).toHaveTextContent("Đăng ký đến hết ngày 05/01/2099");
  expect(found).toHaveTextContent("Còn 2/20 chỗ");
});

test("a full activity still takes a registration, for the queue", async () => {
  await renderApp("/guardian", family({ 11: [ACTIVITY({ places_left: 0 })] }).handler);
  expect(await item()).toHaveTextContent("Hết chỗ, đăng ký thì vào hàng chờ");
  expect(within(await item()).getByRole("button", { name: /^Đăng ký/ })).toBeEnabled();
});

test("without any activity the block says so", async () => {
  await renderApp("/guardian", family({}).handler);
  expect(await within(await block()).findByText(/Chưa có hoạt động nào/)).toBeInTheDocument();
});

test("a Guardian reads the whole consent text, and what was shown is what is sent", async () => {
  const long = `${"Điều khoản. ".repeat(200)}Hết.`;
  const list = [ACTIVITY({ consent_text: long })];
  const { handler, posts } = family(
    { 11: list },
    {
      answer: () => ({
        status: 200,
        body: ACTIVITY({ consent_text: long, places_left: 1, registration: REGISTRATION() }),
      }),
    },
  );
  const { queryClient } = await renderApp("/guardian", handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  expect(posts).toEqual([]);
  expect(dialog).toHaveTextContent(long);
  // The list is read again while the dialog is open: the text on the screen stays the one sent.
  list[0] = ACTIVITY({ place: "Nhà đa năng", consent_text: "Khác", consent_text_sha256: "other" });
  await queryClient.invalidateQueries({ queryKey: childActivitiesQuery(11).queryKey });
  await screen.findByText("Nhà đa năng");
  expect(dialog).toHaveTextContent(long);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đồng ý và đăng ký" }));
  await waitFor(() =>
    expect(posts).toEqual([
      {
        path: "/api/portal/children/11/activities/1/register/",
        body: { consent: { text_sha256: SHA } },
      },
    ]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await item()).toHaveTextContent("Đã có chỗ");
});

test("a Guardian agrees to what the student asked for", async () => {
  const asked = REGISTRATION({ status: "awaiting_consent", consent: "missing" });
  const { handler, posts } = family(
    { 11: [ACTIVITY({ registration: asked })] },
    { answer: () => ({ status: 200, body: ACTIVITY({ registration: REGISTRATION() }) }) },
  );
  await renderApp("/guardian", handler);
  expect(await item()).toHaveTextContent("Chờ phụ huynh đồng ý");
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đọc và đồng ý/ }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(TEXT);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đồng ý" }));
  await waitFor(() =>
    expect(posts).toEqual([
      {
        path: "/api/portal/children/11/activities/1/consent/",
        body: { given: true, text_sha256: SHA },
      },
    ]),
  );
});

test("a text that changed is not agreed to: it is read again first", async () => {
  const { handler } = family(
    { 11: [ACTIVITY()] },
    { answer: () => ({ status: 400, body: { text_sha256: ["changed_meanwhile"] } }) },
  );
  await renderApp("/guardian", handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Đồng ý và đăng ký" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/vừa thay đổi/);
  expect(within(dialog).getByRole("button", { name: "Đồng ý và đăng ký" })).toBeDisabled();
});

test("a student registers alone, and only a Guardian is offered to agree", async () => {
  const asked = REGISTRATION({ status: "awaiting_consent", consent: "missing" });
  const { handler, posts } = family(
    { 11: [ACTIVITY()] },
    { me: STUDENT, answer: () => ({ status: 200, body: ACTIVITY({ registration: asked }) }) },
  );
  await renderApp("/guardian", handler);
  expect(await item()).toHaveTextContent("Cần phụ huynh đồng ý");
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  await waitFor(async () => expect(await item()).toHaveTextContent("Chờ phụ huynh đồng ý"));
  expect(posts).toEqual([{ path: "/api/portal/children/11/activities/1/register/", body: {} }]);
  expect(within(await item()).queryByRole("button", { name: /đồng ý/ })).not.toBeInTheDocument();
});

test("withdrawing is asked about first", async () => {
  const { handler, posts } = family(
    { 11: [ACTIVITY({ registration: REGISTRATION() })] },
    {
      answer: () => ({
        status: 200,
        body: ACTIVITY({ registration: REGISTRATION({ status: "withdrawn" }) }),
      }),
    },
  );
  await renderApp("/guardian", handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Rút đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Rút đăng ký" }));
  await waitFor(async () => expect(await item()).toHaveTextContent("Đã rút đăng ký"));
  expect(posts.map((p) => p.path)).toEqual(["/api/portal/children/11/activities/1/withdraw/"]);
  // Asked again on the same row, while it is open.
  expect(within(await item()).getByRole("button", { name: /^Đăng ký lại/ })).toBeEnabled();
});

const NEXT = /Chỗ này sẽ dành cho học sinh tiếp theo/;
test.each([
  ["with a place", {}, NEXT, /xếp cuối hàng/],
  ["closed", { status: "closed" }, NEXT, /không đăng ký lại được/],
  ["past its last day", { registers_until: "2020-01-05" }, NEXT, /không đăng ký lại được/],
  [
    "in the queue",
    { registration: REGISTRATION({ status: "waiting", queue_place: 2 }) },
    null,
    /xếp cuối hàng/,
  ],
  ["without a capacity", { capacity: null, places_left: null }, null, /Vẫn đăng ký lại được/],
] as [string, Partial<ChildActivity>, RegExp | null, RegExp][])(
  "withdrawing says what it means: %s",
  async (_, over, next, words) => {
    const activity = ACTIVITY({ registration: REGISTRATION(), ...over });
    await renderApp("/guardian", family({ 11: [activity] }).handler);
    fireEvent.click(within(await item()).getByRole("button", { name: /^Rút đăng ký/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(words);
    if (next) expect(dialog).toHaveTextContent(next);
    else expect(dialog).not.toHaveTextContent(NEXT);
  },
);

test.each([
  ["closed or cancelled", { status: 404 }, /Hoạt động không còn nhận đăng ký/],
  [
    "past its last day",
    { status: 400, body: { constraint: ["registration_deadline"] } },
    /Đã hết hạn đăng ký/,
  ],
])("a refusal is said although the activity left the list: %s", async (_, reply, words) => {
  const lists = { 11: [ACTIVITY({ needs_consent: false, consent_text: "" })] };
  const answer = () => {
    lists[11] = [];
    return { body: undefined, ...reply };
  };
  await renderApp("/guardian", family(lists, { answer }).handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  await within(await block()).findByText(/Chưa có hoạt động nào/);
  const alert = within(await block()).getByRole("alert");
  expect(alert).toHaveTextContent(words);
  expect(alert).toHaveTextContent("Hội trại xuân");
  expect(alert).not.toHaveTextContent(/quyền/);
});

test("the dialog stays with its refusal although the activity left the list", async () => {
  const lists = { 11: [ACTIVITY()] };
  const answer = () => {
    lists[11] = [];
    return { status: 404, body: undefined };
  };
  await renderApp("/guardian", family(lists, { answer }).handler);
  const group = await block();
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Đồng ý và đăng ký" }));
  await within(group).findByText(/Chưa có hoạt động nào/);
  expect(within(dialog).getByRole("alert")).toHaveTextContent(/không còn nhận đăng ký/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(within(group).getByRole("heading", { name: "Hoạt động" })).toHaveFocus();
});

test("the list read again does not close an open dialog", async () => {
  const lists: Record<number, ChildActivity[]> = { 11: [ACTIVITY()] };
  const { queryClient } = await renderApp("/guardian", family(lists).handler);
  const group = await block();
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  lists[11] = [];
  await queryClient.invalidateQueries({ queryKey: childActivitiesQuery(11).queryKey });
  await within(group).findByText(/Chưa có hoạt động nào/);
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveTextContent(TEXT);
});

test("after a step the list is read again: another activity may have moved with it", async () => {
  const football = { id: 2, title: "Bóng đá", needs_consent: false, consent_text: "" };
  const lists = {
    11: [ACTIVITY({ needs_consent: false, consent_text: "" }), ACTIVITY(football)],
  };
  const answer = () => {
    lists[11][1] = ACTIVITY({ ...football, places_left: 0 });
    return { status: 200, body: ACTIVITY({ registration: REGISTRATION() }) };
  };
  await renderApp("/guardian", family(lists, { answer }).handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  await waitFor(async () => expect(await item("Bóng đá")).toHaveTextContent(/Hết chỗ/));
  expect(await item()).toHaveTextContent("Đã có chỗ");
});

test.each<[string, Partial<ChildActivity>, RegExp, RegExp | null]>([
  [
    "in the queue",
    { registration: REGISTRATION({ status: "waiting", queue_place: 3 }) },
    /Đang chờ, thứ 3 trong hàng/,
    /^Rút đăng ký/,
  ],
  [
    "removed",
    { registration: REGISTRATION({ status: "removed", reason: "Trùng lịch thi" }) },
    /Nhà trường đã rút tên.*Lý do: Trùng lịch thi/,
    null,
  ],
  [
    "cancelled",
    { status: "cancelled", cancel_reason: "Trời mưa", registration: REGISTRATION() },
    /Hoạt động đã hủy.*Lý do: Trời mưa/,
    null,
  ],
  ["out of the class", { registration: REGISTRATION({ left: true }) }, /Đã rời lớp/, null],
  [
    "ended by leaving the class",
    { registration: REGISTRATION({ status: "withdrawn", left: true }) },
    /^(?!.*Đã rút đăng ký).*Đã rời lớp/,
    null,
  ],
  [
    "closed, with a place",
    { status: "closed", registration: REGISTRATION() },
    /Đã có chỗ/,
    /^Rút đăng ký/,
  ],
  [
    "after the last day, without an agreement",
    {
      registers_until: "2020-01-05",
      registration: REGISTRATION({ status: "awaiting_consent", consent: "missing" }),
    },
    /Chờ phụ huynh đồng ý.*Đã hết hạn đăng ký/,
    /^Rút đăng ký/,
  ],
  [
    "after the last day, withdrawn",
    {
      registers_until: "2020-01-05",
      registration: REGISTRATION({ status: "withdrawn" }),
    },
    /Đã rút đăng ký.*Đã hết hạn đăng ký/,
    null,
  ],
])("a registration %s is said in words", async (_, over, words, button) => {
  await renderApp("/guardian", family({ 11: [ACTIVITY(over)] }).handler);
  expect(await item()).toHaveTextContent(words);
  const offered = within(await item())
    .getAllByRole("button")
    .filter((b) => !b.hasAttribute("aria-expanded"));
  if (button) {
    expect(offered).toHaveLength(1);
    expect(offered[0]).toHaveAccessibleName(button);
  } else expect(offered).toEqual([]);
});

test("the last day itself still takes registrations", async () => {
  const today = schoolClock(new Date()).day;
  await renderApp("/guardian", family({ 11: [ACTIVITY({ registers_until: today })] }).handler);
  expect(within(await item()).getByRole("button", { name: /^Đăng ký/ })).toBeEnabled();
});

test("a failure is said at once, and nothing is pressed again until the list is read", async () => {
  const { handler } = family(
    { 11: [ACTIVITY({ needs_consent: false, consent_text: "" })] },
    { answer: () => ({ status: 500, body: {} }) },
  );
  await renderApp("/guardian", handler);
  const button = within(await item()).getByRole("button", { name: /^Đăng ký/ });
  const release = stallReads();
  fireEvent.click(button);
  expect(await within(await item()).findByRole("alert")).toHaveTextContent(/Không kết nối/);
  expect(button).toBeDisabled();
  release();
  await waitFor(() => expect(button).toBeEnabled());
});

test("offline a registration fails, and is not sent later", async () => {
  const { handler } = family({ 11: [ACTIVITY({ needs_consent: false, consent_text: "" })] });
  await renderApp("/guardian", handler);
  const button = within(await item()).getByRole("button", { name: /^Đăng ký/ });
  const tried = goOffline();
  fireEvent.click(button);
  expect(await within(await item()).findByRole("alert")).toHaveTextContent(/Không kết nối/);
  expect(tried.filter((r) => r.method === "POST").length).toBeLessThanOrEqual(1);
  expect(button).toBeEnabled();
});

test("another child has another block: no dialog or message goes with the choice", async () => {
  const { handler } = family(
    {
      11: [ACTIVITY({ needs_consent: false, consent_text: "" })],
      12: [ACTIVITY({ needs_consent: false, consent_text: "" })],
    },
    { answer: () => ({ status: 400, body: { constraint: ["registration_deadline"] } }) },
  );
  await renderApp("/guardian", handler);
  await item();
  // Both lists are read before, so that no loading in between clears the block.
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await item();
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn An" }));
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  expect(await within(await item()).findByRole("alert")).toHaveTextContent("Đã hết hạn đăng ký.");
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await item();
  expect(within(await block()).queryByRole("alert")).not.toBeInTheDocument();
});

test("each child has their own attendance and points", async () => {
  const sessions = [1, 2, 3].map((id) => ({
    id,
    on: `2026-10-0${id}`,
    starts_at: "08:00:00",
    ends_at: "11:00:00",
  }));
  const of = (sessions_present: number, points: number) =>
    ACTIVITY({
      status: "closed",
      sessions,
      registration: REGISTRATION({ sessions_present, points }),
    });
  await renderApp("/guardian", family({ 11: [of(2, 5)], 12: [of(1, 0)] }).handler);
  expect(await item()).toHaveTextContent("Có mặt 2/3 buổi, 5 điểm hoạt động.");
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await waitFor(async () =>
    expect(await item()).toHaveTextContent("Có mặt 1/3 buổi, 0 điểm hoạt động."),
  );
  expect(await block()).not.toHaveTextContent("5 điểm");
});

test("without a session attended nothing is said: it may not have been taken yet", async () => {
  await renderApp(
    "/guardian",
    family({ 11: [ACTIVITY({ registration: REGISTRATION() })] }).handler,
  );
  expect(await item()).toHaveTextContent("Đã có chỗ.");
  expect(await item()).not.toHaveTextContent(/Có mặt|điểm/);
});
