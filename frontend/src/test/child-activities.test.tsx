import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChildActivity } from "@/api/portal";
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
      return answer(post);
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
  await renderApp("/guardian", handler);
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  const dialog = await screen.findByRole("dialog");
  expect(posts).toEqual([]);
  expect(dialog).toHaveTextContent(long);
  // The list is read again while the dialog is open: the text on the screen stays the one sent.
  list[0] = ACTIVITY({ consent_text: "Khác", consent_text_sha256: "other" });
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

test.each([
  ["open", {}, /xếp cuối hàng/],
  ["closed", { status: "closed" }, /không đăng ký lại được/],
  ["past its last day", { registers_until: "2020-01-05" }, /không đăng ký lại được/],
] as [string, Partial<ChildActivity>, RegExp][])(
  "withdrawing from an activity that is %s says what it means",
  async (_, over, words) => {
    const activity = ACTIVITY({ registration: REGISTRATION(), ...over });
    await renderApp("/guardian", family({ 11: [activity] }).handler);
    fireEvent.click(within(await item()).getByRole("button", { name: /^Rút đăng ký/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(words);
  },
);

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
  fireEvent.click(within(await item()).getByRole("button", { name: /^Đăng ký/ }));
  expect(await within(await item()).findByRole("alert")).toHaveTextContent("Đã hết hạn đăng ký.");
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await item();
  expect(within(await block()).queryByRole("alert")).not.toBeInTheDocument();
});
