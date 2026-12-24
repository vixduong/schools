import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { later } from "./grading-fixtures";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

beforeEach(() => {
  // 1 December at the School, still November in UTC.
  vi.useFakeTimers({ now: new Date("2026-11-30T18:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const member = (access?: "read" | "write") => ({
  ...ME,
  // The reverse of the other pages of Thiết lập: the board changes these, the admin reads them.
  capabilities: [
    {
      action: "school.configure",
      scopes: [{ kind: "school", access: access === "write" ? "read" : "write" }],
    },
    ...(access ? [{ action: "channel.configure", scopes: [{ kind: "school", access }] }] : []),
  ],
});

const ZALO = {
  channel: "zalo",
  connected: true,
  enabled: true,
  price: 300,
  monthly_limit: 200000,
  template_id: "ZNS-1",
  sender_name: "",
  used: 42600,
  remaining: 157400,
};
const SMS = {
  ...ZALO,
  channel: "sms",
  connected: false,
  enabled: false,
  price: null,
  monthly_limit: 0,
  template_id: "",
  used: 0,
  remaining: 0,
};
const NONE = { queued: 0, sending: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 };
const SENDS = [
  {
    id: 2,
    notice: 9,
    audience: "homeroom_guardians",
    class_name: "7A",
    channel: "zalo",
    asked_by_name: "Cô Lan",
    status: "refused_limit",
    created_at: "2026-12-01T03:00:00Z",
    recipients: 30,
    estimated_cost: 900000,
    cost: 0,
    messages: NONE,
  },
  {
    id: 1,
    notice: 8,
    audience: "school",
    class_name: null,
    channel: "zalo",
    asked_by_name: "Thầy Hùng",
    status: "done",
    created_at: "2026-12-01T02:00:00Z",
    recipients: 142,
    estimated_cost: 42600,
    cost: 42600,
    messages: { ...NONE, delivered: 140, failed: 2 },
    // The API sends no such thing; were it to, it would not be shown.
    to: [{ name: "Phạm Văn Kín", phone: "0912000101" }],
  },
];

type Patch = { path: string; body: unknown };

function settingsApi({
  access = "write",
  rows = { now: [ZALO, SMS] },
  sends = SENDS,
  patches = [],
  answer,
}: {
  access?: "read" | "write";
  rows?: { now: Record<string, unknown>[] | number }; // or the status of a refused read
  sends?: unknown[] | number;
  patches?: Patch[];
  answer?: () => Reply | Promise<Reply>;
} = {}) {
  return async (r: Request) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: member(access) };
    if (pathname === "/api/setup/channels/usage/")
      return typeof sends === "number"
        ? { status: sends }
        : { status: 200, body: searchParams.get("month") === "2026-12" ? sends : [] };
    if (r.method === "PATCH") {
      const body = JSON.parse(await r.clone().text());
      patches.push({ path: pathname, body });
      if (answer || typeof rows.now === "number") return answer?.();
      const channel = pathname.split("/").at(-2);
      rows.now = rows.now.map((row) => (row.channel === channel ? { ...row, ...body } : row));
      return { status: 200, body: rows.now.find((row) => row.channel === channel) };
    }
    if (pathname === "/api/setup/channels/")
      return typeof rows.now === "number"
        ? { status: rows.now }
        : { status: 200, body: structuredClone(rows.now) };
  };
}

const open = (api?: Parameters<typeof settingsApi>[0]) =>
  renderApp("/setup/channels", settingsApi(api));
const zalo = () => screen.findByRole("region", { name: "Zalo" });
const value = (region: HTMLElement, term: string) =>
  within(region).getByText(term, { selector: "dt" }).nextElementSibling;

async function askLimit(text: string) {
  const region = await zalo();
  fireEvent.change(within(region).getByLabelText("Hạn mức tháng mới (đồng)"), {
    target: { value: text },
  });
  fireEvent.click(within(region).getByRole("button", { name: "Đổi hạn mức Zalo" }));
  return region;
}

test("a channel shows its price, limit, use and rest in đồng, and one without a provider says so", async () => {
  await open();
  const region = await zalo();
  expect(region).toHaveTextContent("Đang bật");
  expect(value(region, "Giá")).toHaveTextContent(/^300 đ mỗi tin$/);
  expect(value(region, "Hạn mức tháng")).toHaveTextContent(/^200.000 đ$/);
  expect(value(region, "Đã dùng tháng này")).toHaveTextContent(/^42.600 đ/);
  expect(value(region, "Tháng này còn")).toHaveTextContent(/^157.400 đ$/);
  const sms = screen.getByRole("region", { name: "SMS" });
  expect(sms).toHaveTextContent("Trường chưa kết nối dịch vụ gửi tin.");
  expect(within(sms).queryByRole("button")).not.toBeInTheDocument();
});

test("a limit is changed after both amounts were read, with the one that was shown", async () => {
  const patches: Patch[] = [];
  await open({ patches });
  const region = await askLimit("2.000.000");
  const dialog = await screen.findByRole("dialog", { name: "Đổi hạn mức tháng của Zalo?" });
  expect(dialog).toHaveTextContent("Từ 200.000 đ thành 2.000.000 đ.");
  expect(patches).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: /^Đổi thành 2\.000\.000\sđ$/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(patches).toEqual([
    {
      path: "/api/setup/channels/zalo/",
      body: { monthly_limit: 2000000, shown_limit: 200000 },
    },
  ]);
  expect(value(region, "Hạn mức tháng")).toHaveTextContent(/^2.000.000 đ$/);
  expect(within(region).getByRole("status")).toHaveTextContent("Đã lưu.");
  expect(within(region).getByLabelText("Hạn mức tháng mới (đồng)")).toHaveValue("");
  await waitFor(() =>
    expect(within(region).getByRole("button", { name: "Đổi hạn mức Zalo" })).toHaveFocus(),
  );
});

test("a limit that someone else changes meanwhile does not change under the question", async () => {
  const patches: Patch[] = [];
  const rows = { now: [ZALO, SMS] as Record<string, unknown>[] };
  const { queryClient } = await open({
    patches,
    rows,
    answer: () => ({ status: 400, body: { monthly_limit: ["changed"] } }),
  });
  const region = await askLimit("2.000.000");
  const dialog = await screen.findByRole("dialog");
  rows.now = [{ ...ZALO, monthly_limit: 500000 }, SMS];
  await queryClient.invalidateQueries();
  await waitFor(() => expect(value(region, "Hạn mức tháng")).toHaveTextContent(/^500.000 đ$/));
  expect(dialog).toHaveTextContent("Từ 200.000 đ thành 2.000.000 đ.");
  fireEvent.click(within(dialog).getByRole("button", { name: /^Đổi thành/ }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Hạn mức vừa được đổi nên chưa lưu. Đóng để xem số mới rồi hãy đổi lại.",
  );
  expect(patches.map((p) => p.body)).toEqual([{ monthly_limit: 2000000, shown_limit: 200000 }]);
});

test("a channel is turned on with the limit that was shown", async () => {
  const patches: Patch[] = [];
  await open({ patches, rows: { now: [{ ...ZALO, enabled: false }, SMS] } });
  fireEvent.click(within(await zalo()).getByRole("button", { name: "Bật Zalo" }));
  const dialog = await screen.findByRole("dialog", { name: "Bật Zalo?" });
  expect(dialog).toHaveTextContent("tối đa 200.000 đ mỗi tháng");
  fireEvent.click(within(dialog).getByRole("button", { name: "Bật Zalo" }));
  await waitFor(() =>
    expect(patches.map((p) => p.body)).toEqual([{ enabled: true, shown_limit: 200000 }]),
  );
});

test("a change is held while the settings are read again", async () => {
  const { queryClient } = await open();
  await askLimit("2.000.000");
  const dialog = await screen.findByRole("dialog");
  const confirm = within(dialog).getByRole("button", { name: /^Đổi thành/ });
  expect(confirm).toBeEnabled();
  const release = stallReads();
  void queryClient.invalidateQueries();
  await waitFor(() => expect(confirm).toBeDisabled());
  release();
  await waitFor(() => expect(confirm).toBeEnabled());
});

test("a change is held while the network is gone, and the reason is said", async () => {
  const { queryClient } = await open();
  await askLimit("2.000.000");
  const dialog = await screen.findByRole("dialog");
  goOffline();
  void queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Chưa đọc lại được số đang có nên chưa đổi được. Kiểm tra mạng rồi tải lại trang.",
  );
  expect(within(dialog).getByRole("button", { name: /^Đổi thành/ })).toBeDisabled();
});

test.each([
  [500, "Kiểm tra mạng rồi tải lại trang."],
  [403, "Bạn không còn quyền xem phần này"],
])("a change is held after a read that failed with %d", async (status, text) => {
  vi.useFakeTimers({ now: new Date("2026-11-30T18:00:00Z"), shouldAdvanceTime: true });
  const rows = { now: [ZALO, SMS] as Record<string, unknown>[] | number };
  const { queryClient } = await open({ rows });
  await askLimit("2.000.000");
  const dialog = await screen.findByRole("dialog");
  rows.now = status;
  void queryClient.invalidateQueries();
  await vi.advanceTimersByTimeAsync(20_000);
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("Chưa đọc lại được số đang có nên chưa đổi được.");
  expect(alert).toHaveTextContent(text);
  expect(within(dialog).getByRole("button", { name: /^Đổi thành/ })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Huỷ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const page = await screen.findByText(/^Chưa đọc lại được dữ liệu nên các số dưới đây/);
  expect(page).toHaveTextContent(text);
});

test("a refused read is not blamed on the network", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-30T18:00:00Z"), shouldAdvanceTime: true });
  await open({ rows: { now: 403 }, sends: 403 });
  await vi.advanceTimersByTimeAsync(20_000);
  const alerts = await screen.findAllByRole("alert");
  expect(alerts).toHaveLength(2); // the settings and the ledger
  for (const alert of alerts) {
    expect(alert).toHaveTextContent("Bạn không còn quyền xem phần này");
    expect(alert).not.toHaveTextContent("mạng");
  }
});

test("a change that is not confirmed changes nothing", async () => {
  const patches: Patch[] = [];
  await open({ patches });
  await askLimit("20000");
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Huỷ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(patches).toEqual([]);
});

test.each(["", "2.00", "2,5", "1.0000", "-5", "1e6", "abc", "1.000.000.001"])(
  "%j is no amount and asks for nothing",
  async (text) => {
    await open();
    const region = await askLimit(text);
    expect(
      within(region).getByText("Nhập số tiền từ 0 đến 1.000.000.000 đ, ví dụ 500.000."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const input = within(region).getByLabelText("Hạn mức tháng mới (đồng)");
    expect(input).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(input).toHaveFocus());
  },
);

test.each([
  ["0", "Hạn mức 0 đ thì không gửi thêm được thông báo nào."],
  ["30000", "Tháng này đã dùng 42.600 đ nên không gửi thêm được."],
])("a limit of %s says what it stops", async (text, says) => {
  await open();
  await askLimit(text);
  expect(await screen.findByRole("dialog")).toHaveTextContent(says);
});

test("turning a channel off says what becomes of the waiting messages, and sends that alone", async () => {
  const patches: Patch[] = [];
  await open({ patches });
  const region = await zalo();
  const off = within(region).getByRole("button", { name: "Tắt Zalo" });
  off.focus();
  fireEvent.click(off);
  const dialog = await screen.findByRole("dialog", { name: "Tắt Zalo?" });
  expect(dialog).toHaveTextContent("Tin đang chờ sẽ bị bỏ qua, không tính tiền");
  fireEvent.click(within(dialog).getByRole("button", { name: "Tắt Zalo" }));
  expect(await within(region).findByText("Đang tắt")).toBeInTheDocument();
  expect(patches).toEqual([{ path: "/api/setup/channels/zalo/", body: { enabled: false } }]);
  const on = await within(region).findByRole("button", { name: "Bật Zalo" });
  await waitFor(() => expect(on).toHaveFocus());
});

test("a channel that lost its provider can still be turned off, and only that", async () => {
  await open({ rows: { now: [{ ...ZALO, connected: false }, SMS] } });
  const region = await zalo();
  expect(region).toHaveTextContent("Trường chưa kết nối dịch vụ gửi tin.");
  expect(
    within(region)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Tắt Zalo"]);
  fireEvent.click(within(region).getByRole("button", { name: "Tắt Zalo" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Tắt Zalo" }));
  // Its last button is gone with it: the focus is not lost.
  await waitFor(() => expect(within(region).getByRole("heading", { name: "Zalo" })).toHaveFocus());
  expect(within(region).queryByRole("button")).not.toBeInTheDocument();
});

test("after a lost answer the change is not said to be done, and is held until it is read again", async () => {
  const rows = { now: [ZALO, SMS] as Record<string, unknown>[] };
  await open({
    rows,
    answer: () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const region = await zalo();
  fireEvent.click(within(region).getByRole("button", { name: "Tắt Zalo" }));
  const dialog = await screen.findByRole("dialog");
  const release = stallReads();
  const confirm = within(dialog).getByRole("button", { name: "Tắt Zalo" });
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không nhận được trả lời của máy chủ nên chưa rõ đã đổi hay chưa.",
  );
  expect(confirm).toBeDisabled();
  expect(region).toHaveTextContent("Đang bật");
  release();
  await waitFor(() => expect(confirm).toBeEnabled());
});

test("when the network goes with the answer, the settings shown are said to be old", async () => {
  await open();
  const region = await zalo();
  goOffline();
  fireEvent.click(within(region).getByRole("button", { name: "Tắt Zalo" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Tắt Zalo" }));
  await within(dialog).findByRole("alert");
  fireEvent.click(within(dialog).getByRole("button", { name: "Huỷ" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(
    await screen.findByText(
      "Chưa đọc lại được dữ liệu nên các số dưới đây có thể đã cũ. Kiểm tra mạng rồi tải lại trang.",
    ),
  ).toBeVisible();
});

test.each([
  [
    "no provider",
    { status: 409, body: { status: ["no_provider"] } },
    "Trường chưa kết nối dịch vụ gửi tin nên chưa đổi được.",
  ],
  [
    "a lost role",
    { status: 403, body: { detail: "You do not have permission to perform this action." } },
    "Bạn không có quyền đổi phần này.",
  ],
  [
    "a refused amount",
    { status: 400, body: { monthly_limit: ["max_value"] } },
    "Chưa đổi được. Tải lại trang rồi thử lại.",
  ],
])("%s refuses the change in words", async (_name, reply, text) => {
  await open({ answer: () => reply });
  fireEvent.click(within(await zalo()).getByRole("button", { name: "Tắt Zalo" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Tắt Zalo" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
});

test("the second press of a double click does not confirm a change", async () => {
  const patches: Patch[] = [];
  await open({ patches });
  fireEvent.click(within(await zalo()).getByRole("button", { name: "Tắt Zalo" }), { detail: 1 });
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Tắt Zalo" }), { detail: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(patches).toEqual([]);
});

test("the dialog stays, and one request goes out, while a change is on its way", async () => {
  const slow = later();
  const patches: Patch[] = [];
  await open({ patches, answer: () => slow.reply });
  fireEvent.click(within(await zalo()).getByRole("button", { name: "Tắt Zalo" }));
  const dialog = await screen.findByRole("dialog");
  const confirm = within(dialog).getByRole("button", { name: "Tắt Zalo" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm).toBeDisabled());
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Huỷ" })).toBeDisabled();
  slow.answer({ status: 200, body: { ...ZALO, enabled: false } });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(patches).toHaveLength(1);
});

test("the ledger names each send by month, its results and cost, and never to whom", async () => {
  const { calls } = await open();
  const list = await screen.findByRole("list", { name: "Các lần gửi" });
  const [refused, done] = within(list).getAllByRole("listitem", { name: /^Zalo/ });
  expect(refused).toHaveTextContent("Zalo · Phụ huynh lớp 7A");
  expect(refused).toHaveTextContent("Không gửi vì vượt hạn mức tháng");
  expect(done).toHaveTextContent("Zalo · Toàn trường");
  expect(done).toHaveTextContent("Thầy Hùng yêu cầu lúc");
  expect(done).toHaveTextContent("2 tin không gửi được hoặc chưa rõ kết quả");
  expect(done).toHaveTextContent("Chi phí tính đến nay 42.600 đ.");
  expect(
    screen.getByText("Chi phí tối đa của các lần gửi trong tháng: Zalo 42.600 đ, SMS 0 đ."),
  ).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Phạm Văn Kín|\d{7,}/);
  // The School's month, not the browser's or UTC's.
  const month = screen.getByRole("combobox", { name: "Tháng" });
  expect(month).toHaveDisplayValue("Tháng 12/2026");
  fireEvent.change(month, { target: { value: "2026-11" } });
  expect(await screen.findByText("Tháng này không có lần gửi nào.")).toBeInTheDocument();
  expect(
    calls
      .map((r) => new URL(r.url))
      .filter((u) => u.pathname.endsWith("/usage/"))
      .map((u) => u.search),
  ).toEqual(["?month=2026-12", "?month=2026-11"]);
});

test("the School admin reads all of it and changes none", async () => {
  await open({ access: "read" });
  const region = await zalo();
  expect(value(region, "Hạn mức tháng")).toHaveTextContent(/^200.000 đ$/);
  expect(within(region).queryByRole("button")).not.toBeInTheDocument();
  expect(within(region).queryByRole("textbox")).not.toBeInTheDocument();
  expect(await screen.findByRole("list", { name: "Các lần gửi" })).toBeInTheDocument();
});

test("a member without the right asks the server for nothing", async () => {
  const { calls } = await renderApp("/setup/channels", (r) =>
    new URL(r.url).pathname === "/api/auth/me/" ? { status: 200, body: member() } : undefined,
  );
  expect(await screen.findByText("Bạn không có quyền xem phần này.")).toBeVisible();
  expect(calls.filter((r) => r.url.includes("/channels/"))).toEqual([]);
});

test.each([
  ["write", true],
  ["read", true],
  [undefined, false],
] as const)("Thiết lập lists the page for a member with %s access: %s", async (access, listed) => {
  await renderApp("/setup", (r) =>
    new URL(r.url).pathname === "/api/auth/me/" ? { status: 200, body: member(access) } : undefined,
  );
  const list = await screen.findByRole("list", { name: "Các trang thiết lập" });
  expect(within(list).queryAllByRole("link", { name: "Tin nhắn Zalo và SMS" })).toHaveLength(
    listed ? 1 : 0,
  );
});
