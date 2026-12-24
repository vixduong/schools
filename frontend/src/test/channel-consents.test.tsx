import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { later } from "./grading-fixtures";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const GUARDIAN = {
  ...ME,
  capabilities: [
    { action: "channel.consent", scopes: [{ kind: "linked", access: "write", students: [11] }] },
  ],
};
const AN = { id: 11, name: "Nguyễn An", class_name: "7A", left: false };
const BINH = { id: 12, name: "Nguyễn Bình", class_name: "9B", left: false };
const row = (channel: string, given: boolean, connected = true) => ({ channel, connected, given });

type Put = { path: string; body: unknown };

function consentApi({
  me = GUARDIAN,
  children = [AN],
  rows = { now: [row("zalo", false), row("sms", false)] },
  puts = [],
  answer,
  read,
}: {
  me?: unknown;
  children?: unknown[];
  rows?: { now: { channel: string; connected: boolean; given: boolean }[] };
  puts?: Put[];
  answer?: () => Reply | Promise<Reply>;
  read?: number; // the status of a refused read
} = {}) {
  return async (r: Request) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/portal/children/") return { status: 200, body: children };
    if (r.method === "PUT") {
      const body = JSON.parse(await r.clone().text());
      puts.push({ path: pathname, body });
      if (answer) return answer();
      const channel = pathname.split("/").at(-2);
      rows.now = rows.now.map((c) => (c.channel === channel ? { ...c, ...body } : c));
      return { status: 200, body: rows.now.find((c) => c.channel === channel) };
    }
    if (pathname === "/api/portal/channels/" && read) return { status: read };
    if (pathname === "/api/portal/channels/")
      return { status: 200, body: structuredClone(rows.now) };
  };
}

const open = (api?: Parameters<typeof consentApi>[0]) => renderApp("/guardian", consentApi(api));
const block = () => screen.findByRole("region", { name: "Nhận tin qua Zalo, SMS" });
const channel = async (name: string) => within(await block()).findByRole("listitem", { name });

test("a Guardian reads what is sent and to which number before agreeing to one channel alone", async () => {
  const puts: Put[] = [];
  await open({ puts });
  const region = await block();
  for (const text of [
    "Tên trường, tên gọi của học sinh, câu “có thông báo mới từ nhà trường” và địa chỉ trang của trường.",
    "Không có tiêu đề hay nội dung thông báo.",
    "Số điện thoại của tài khoản bạn đang dùng.",
    "Lựa chọn của bạn dùng chung cho mọi học sinh liên kết với tài khoản này.",
    "Mỗi tin chỉ nêu tên một học sinh, kể cả khi thông báo dành cho nhiều em.",
  ])
    expect(region).toHaveTextContent(text);
  const zalo = await channel("Zalo");
  expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn chưa đồng ý nhận tin.");
  fireEvent.click(within(zalo).getByRole("button", { name: "Đồng ý nhận tin Zalo" }));
  await waitFor(() =>
    expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn đang đồng ý nhận tin."),
  );
  expect(puts).toEqual([{ path: "/api/portal/channels/zalo/", body: { given: true } }]);
  expect(within(await channel("SMS")).getByRole("status")).toHaveTextContent(
    "Bạn chưa đồng ý nhận tin.",
  );
});

test("a consent is shown taken back only once the server says so", async () => {
  const slow = later();
  const puts: Put[] = [];
  const rows = { now: [row("zalo", true), row("sms", false)] };
  await open({ rows, puts, answer: () => slow.reply });
  const zalo = await channel("Zalo");
  const button = within(zalo).getByRole("button", { name: "Thôi nhận tin Zalo" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
  expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn đang đồng ý nhận tin.");
  rows.now = [row("zalo", false), row("sms", false)];
  slow.answer({ status: 200, body: row("zalo", false) });
  await waitFor(() =>
    expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn chưa đồng ý nhận tin."),
  );
  expect(puts).toEqual([{ path: "/api/portal/channels/zalo/", body: { given: false } }]);
});

test("the second press of a double click does not take back what the first one agreed to", async () => {
  const puts: Put[] = [];
  await open({ puts });
  const zalo = await channel("Zalo");
  const button = within(zalo).getByRole("button", { name: "Đồng ý nhận tin Zalo" });
  fireEvent.click(button, { detail: 1 });
  await waitFor(() => expect(button).toHaveTextContent("Thôi nhận tin Zalo"));
  await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(button, { detail: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(puts.map((put) => put.body)).toEqual([{ given: true }]);
});

test("a withdrawal the server did not take is not shown as one", async () => {
  const slow = later();
  await open({
    rows: { now: [row("zalo", true), row("sms", false)] },
    answer: () => slow.reply,
  });
  const zalo = await channel("Zalo");
  const button = within(zalo).getByRole("button", { name: "Thôi nhận tin Zalo" });
  stallReads(); // what is shown is the answer's, not a later read's
  fireEvent.click(button);
  await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
  slow.answer({ status: 200, body: row("zalo", true) });
  await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
  expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn đang đồng ý nhận tin.");
});

test("after a lost answer no state is claimed until it is read again", async () => {
  const puts: Put[] = [];
  await open({
    rows: { now: [row("zalo", true), row("sms", false)] },
    puts,
    answer: () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const zalo = await channel("Zalo");
  const button = within(zalo).getByRole("button", { name: "Thôi nhận tin Zalo" });
  const release = stallReads();
  fireEvent.click(button);
  expect(await within(zalo).findByRole("alert")).toHaveTextContent(
    "Không nhận được trả lời của máy chủ nên chưa rõ đã đổi hay chưa.",
  );
  expect(within(zalo).getByRole("status")).toHaveTextContent(/^Đang xem lại/);
  fireEvent.click(button);
  await new Promise((resolve) => setTimeout(resolve, 50)); // a second PUT would be out by now
  expect(puts).toHaveLength(1);
  release();
  await waitFor(() =>
    expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn đang đồng ý nhận tin."),
  );
  expect(within(zalo).getByRole("alert")).toBeInTheDocument();
});

test("when the network goes with the answer, the state before it is not claimed", async () => {
  await open();
  const zalo = await channel("Zalo");
  goOffline();
  fireEvent.click(within(zalo).getByRole("button", { name: "Đồng ý nhận tin Zalo" }));
  expect(await within(zalo).findByRole("alert")).toHaveTextContent("chưa rõ đã đổi hay chưa");
  // It may have been recorded: neither yes nor no.
  await waitFor(() =>
    expect(within(zalo).getByRole("status")).toHaveTextContent(
      "Chưa xem lại được trạng thái. Tải lại trang để xem.",
    ),
  );
  expect(zalo).not.toHaveTextContent("Bạn chưa đồng ý");
});

test("a refused yes says why", async () => {
  await open({
    answer: () => ({
      status: 403,
      body: { detail: "You do not have permission to perform this action." },
    }),
  });
  const zalo = await channel("Zalo");
  fireEvent.click(within(zalo).getByRole("button", { name: "Đồng ý nhận tin Zalo" }));
  expect(await within(zalo).findByRole("alert")).toHaveTextContent(
    "Bạn không còn quyền với việc này. Tải lại trang để xem.",
  );
});

test("a refusal that is not the member's right is no lost answer either", async () => {
  await open({ answer: () => ({ status: 403, body: { detail: "CSRF Failed" } }) });
  const zalo = await channel("Zalo");
  fireEvent.click(within(zalo).getByRole("button", { name: "Đồng ý nhận tin Zalo" }));
  expect(await within(zalo).findByRole("alert")).toHaveTextContent(
    "Chưa đổi được. Tải lại trang rồi thử lại.",
  );
});

test("a refused read is not blamed on the network", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await open({ read: 403 });
    await vi.advanceTimersByTimeAsync(20_000);
    const alert = await within(await block()).findByRole("alert");
    expect(alert).toHaveTextContent("Không tải được các đồng ý đã cho.");
    expect(alert).toHaveTextContent("Bạn không còn quyền xem phần này");
    expect(alert).not.toHaveTextContent("mạng");
  } finally {
    vi.useRealTimers();
  }
});

test("without a provider nothing is sent and it says so; a consent given before can still be taken back", async () => {
  await open({ rows: { now: [row("zalo", true, false), row("sms", false, false)] } });
  const zalo = await channel("Zalo");
  const sms = await channel("SMS");
  for (const item of [zalo, sms])
    expect(item).toHaveTextContent(
      "Trường chưa kết nối dịch vụ gửi tin nên hiện không gửi tin nào.",
    );
  expect(within(zalo).getByRole("button", { name: "Thôi nhận tin Zalo" })).toBeInTheDocument();
  expect(within(sms).queryByRole("button")).not.toBeInTheDocument();
});

test("a student is not asked", async () => {
  const { calls } = await open({ me: ME });
  await screen.findByRole("heading", { name: "Nguyễn An" });
  await waitFor(() => expect(calls.some((r) => r.url.endsWith("/portal/channels/"))).toBe(true));
  await screen.findByRole("heading", { name: "Thông báo" });
  expect(screen.queryByText("Nhận tin qua Zalo, SMS")).not.toBeInTheDocument();
});

test("whoever is linked to no student any more can still take a consent back", async () => {
  await open({
    me: ME,
    children: [],
    rows: { now: [row("zalo", true), row("sms", false)] },
  });
  const zalo = await channel("Zalo");
  fireEvent.click(within(zalo).getByRole("button", { name: "Thôi nhận tin Zalo" }));
  await waitFor(() =>
    expect(within(zalo).getByRole("status")).toHaveTextContent("Bạn chưa đồng ý nhận tin."),
  );
  // Agreeing is a linked Guardian's alone.
  expect(within(zalo).queryByRole("button")).not.toBeInTheDocument();
});

test("the agreement is the person's, not a child's: another child changes nothing", async () => {
  const { calls } = await open({ children: [AN, BINH] });
  await channel("Zalo");
  fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
  await screen.findByRole("heading", { name: "Nguyễn Bình" });
  expect(await channel("Zalo")).toBeInTheDocument();
  expect(calls.filter((r) => r.url.endsWith("/portal/channels/"))).toHaveLength(1);
});
