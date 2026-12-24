import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { NoticeChannel } from "@/api/channels";
import { peopleText } from "@/lib/channels";
import { later } from "./grading-fixtures";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const member = (...kinds: string[]) => ({
  ...ME,
  capabilities: [
    { action: "channel.send", scopes: kinds.map((kind) => ({ kind, access: "write" })) },
  ],
});

const SENT = {
  id: 9,
  title: "Họp phụ huynh",
  body: "Họp lúc 7 giờ sáng thứ Bảy.",
  sent_at: "2026-11-15T02:00:00Z",
  sender_name: "Cô Lan",
  audience: "school",
  school_class_name: null as string | null,
  subject_group_name: null as string | null,
  recipient_count: 300,
  read_count: 12,
};

const NONE = { queued: 0, sending: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 };
const SEND = {
  id: 1,
  notice: 9,
  audience: "school",
  class_name: null,
  channel: "zalo",
  asked_by_name: "Cô Lan",
  status: "queued",
  created_at: "2026-11-15T03:00:00Z",
  recipients: 142,
  estimated_cost: 42600,
  cost: 42600,
  messages: { ...NONE, queued: 142 },
};
const ZALO = {
  channel: "zalo",
  connected: true,
  enabled: true,
  price: 300,
  recipients: 142,
  without_number: 9,
  not_agreed: 12,
  estimated_cost: 42600,
  remaining: 157400,
  send: null as unknown,
};
const SMS = {
  ...ZALO,
  channel: "sms",
  connected: false,
  enabled: false,
  price: null,
  recipients: 0,
};

type Post = { path: string; body: unknown };

/** The notice's channels as `rows` holds them when asked, and what a send answers. */
function channelsApi({
  me = member("school"),
  sent = [SENT],
  rows,
  posts = [],
  answer = () => ({ status: 201, body: SEND }),
}: {
  me?: unknown;
  sent?: unknown[];
  rows: { now: unknown[] | number };
  posts?: Post[];
  answer?: () => Reply | Promise<Reply>;
}) {
  return async (r: Request) => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: me };
    if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
    if (pathname === "/api/setup/notices/audiences/")
      return { status: 200, body: [{ audience: "school" }] };
    if (pathname === "/api/setup/notices/")
      return { status: 200, body: searchParams.get("sent") ? sent : [] };
    if (r.method === "POST") {
      posts.push({ path: pathname, body: JSON.parse(await r.clone().text()) });
      return answer();
    }
    if (pathname === "/api/setup/notices/9/channels/")
      return typeof rows.now === "number"
        ? { status: rows.now }
        : { status: 200, body: structuredClone(rows.now) };
  };
}

async function openSent() {
  const tab = await screen.findByRole("tab", { name: "Đã gửi" });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  await screen.findAllByRole("article");
}

async function openDialog(api: Parameters<typeof channelsApi>[0]) {
  const app = await renderApp("/notices", channelsApi(api));
  await openSent();
  fireEvent.click(await screen.findByRole("button", { name: /^Gửi thêm qua Zalo \/ SMS/ }));
  return { ...app, dialog: await screen.findByRole("dialog") };
}

const zaloButton = (dialog: HTMLElement) =>
  within(dialog).findByRole("button", { name: "Gửi qua Zalo" });
const confirmButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Gửi cho 142 phụ huynh" });

test("a send is asked for only after the people, those left out, the highest cost and what is left were shown", async () => {
  const posts: Post[] = [];
  const { dialog } = await openDialog({ rows: { now: [ZALO, SMS] }, posts });
  const first = await zaloButton(dialog);
  for (const text of [
    "142 phụ huynh sẽ nhận, 9 không có số điện thoại, 12 chưa đồng ý nhận.",
    "Ước tính tối đa 42.600 đ. Tháng này còn 157.400 đ.",
    "Trường chưa kết nối dịch vụ gửi tin.",
  ])
    expect(dialog).toHaveTextContent(text);
  expect(within(dialog).queryByRole("button", { name: "Gửi qua SMS" })).not.toBeInTheDocument();
  fireEvent.click(first);
  // The confirmation says it again, and nothing has been sent.
  expect(within(dialog).getByRole("heading")).toHaveTextContent("Gửi qua Zalo cho 142 phụ huynh?");
  expect(dialog).toHaveTextContent("9 không có số điện thoại, 12 chưa đồng ý nhận.");
  expect(dialog).toHaveTextContent("Ước tính tối đa 42.600 đ. Tháng này còn 157.400 đ.");
  expect(posts).toEqual([]);
  fireEvent.click(confirmButton(dialog));
  await waitFor(() =>
    expect(posts).toEqual([
      {
        path: "/api/setup/notices/9/channels/zalo/",
        body: { estimated_cost: 42600, recipients: 142 },
      },
    ]),
  );
});

test("an accepted send is said to wait, with the people and the cost of the answer, not of the screen", async () => {
  const rows = { now: [ZALO, SMS] as unknown[] };
  const saved = { ...SEND, recipients: 71, messages: { ...NONE, queued: 71 } };
  const { dialog } = await openDialog({
    rows,
    answer: () => {
      rows.now = [{ ...ZALO, send: saved }, SMS];
      return { status: 201, body: saved };
    },
  });
  fireEvent.click(await zaloButton(dialog));
  fireEvent.click(confirmButton(dialog));
  expect(await within(dialog).findByText("Đang chờ gửi, chưa gửi tin nào")).toBeInTheDocument();
  expect(dialog).toHaveTextContent(
    "Đã nhận yêu cầu gửi qua Zalo cho 71 phụ huynh, tối đa 42.600 đ.",
  );
  expect(dialog).toHaveTextContent("71 tin đang chờ gửi");
  expect(dialog).toHaveTextContent("Tin chỉ được gửi từ 7:00 đến 21:00.");
  expect(dialog).not.toHaveTextContent(/[Đđ]ã gửi/);
  expect(within(dialog).queryByRole("button", { name: "Gửi qua Zalo" })).not.toBeInTheDocument();
});

test("a send over the month's limit answers 201 and is shown as refused", async () => {
  const rows = { now: [ZALO, SMS] as unknown[] };
  const refused = { ...SEND, status: "refused_limit", cost: 0, messages: NONE };
  const { dialog } = await openDialog({
    rows,
    answer: () => {
      rows.now = [{ ...ZALO, remaining: 100, send: refused }, SMS];
      return { status: 201, body: refused };
    },
  });
  fireEvent.click(await zaloButton(dialog));
  fireEvent.click(confirmButton(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không gửi tin nào: chi phí vượt hạn mức còn lại của tháng.",
  );
  expect(dialog).not.toHaveTextContent("Đã nhận yêu cầu");
  expect(await within(dialog).findByText("Không gửi vì vượt hạn mức tháng")).toBeInTheDocument();
});

test.each([
  [
    "a price or a list that changed",
    { status: 400, body: { estimated_cost: ["changed"] } },
    "Giá hoặc số người nhận vừa đổi nên chưa gửi tin nào. Xem số mới rồi gửi.",
  ],
  [
    "a list that changed at the same cost",
    { status: 400, body: { recipients: ["changed"] } },
    "Giá hoặc số người nhận vừa đổi nên chưa gửi tin nào. Xem số mới rồi gửi.",
  ],
  [
    "a channel turned off",
    { status: 400, body: { status: ["off"] } },
    "Kênh này vừa bị tắt nên chưa gửi tin nào.",
  ],
  [
    "a send already asked for",
    { status: 400, body: { status: ["already_sent"] } },
    "Đã có yêu cầu gửi thông báo này qua Zalo, nên không gửi lần nữa.",
  ],
  [
    "nobody left to send to",
    { status: 400, body: { recipients: ["none"] } },
    "Không còn phụ huynh nào nhận được tin nên chưa gửi tin nào.",
  ],
  [
    "a provider that is gone",
    { status: 409, body: { status: ["no_provider"] } },
    "Trường chưa kết nối dịch vụ gửi tin nên chưa gửi tin nào.",
  ],
  [
    "a lost role",
    { status: 403, body: { detail: "You do not have permission to perform this action." } },
    "Bạn không có quyền gửi thông báo này qua Zalo hoặc SMS.",
  ],
])("%s: the refusal is said, and the figures are read again", async (_name, reply, text) => {
  const rows = { now: [ZALO, SMS] as unknown[] };
  const posts: Post[] = [];
  const { dialog } = await openDialog({
    rows,
    posts,
    answer: () => {
      rows.now = [{ ...ZALO, recipients: 150, estimated_cost: 45000 }, SMS];
      return reply;
    },
  });
  fireEvent.click(await zaloButton(dialog));
  fireEvent.click(confirmButton(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
  // Not sent again by itself: the new figures are shown and confirmed first.
  fireEvent.click(await zaloButton(dialog));
  expect(dialog).toHaveTextContent("Ước tính tối đa 45.000 đ.");
  expect(within(dialog).getByRole("button", { name: "Gửi cho 150 phụ huynh" })).toBeEnabled();
  expect(posts).toHaveLength(1);
});

test.each([
  // Fewer people at a higher price: the cost is the same.
  ["people and the price", { recipients: 71, price: 600 }],
  ["rest of the limit", { remaining: 157000 }],
  ["people without a number", { without_number: 10 }],
  ["people who did not agree", { not_agreed: 13 }],
])("when the %s change while they are being confirmed nothing can be sent", async (_name, over) => {
  const rows = { now: [ZALO, SMS] as unknown[] };
  const posts: Post[] = [];
  const { dialog, queryClient } = await openDialog({ rows, posts });
  fireEvent.click(await zaloButton(dialog));
  rows.now = [{ ...ZALO, ...over }, SMS];
  await queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Các số vừa đổi. Quay lại để xem số mới.",
  );
  expect(confirmButton(dialog)).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Quay lại" }));
  expect(dialog).toHaveTextContent(peopleText({ ...ZALO, ...over } as NoticeChannel));
  expect(await zaloButton(dialog)).toBeEnabled();
  expect(posts).toEqual([]);
});

test("neither button sends while the figures are read again", async () => {
  const { dialog, queryClient } = await openDialog({ rows: { now: [ZALO, SMS] } });
  const first = await zaloButton(dialog);
  let release = stallReads();
  void queryClient.invalidateQueries();
  await waitFor(() => expect(first).toBeDisabled());
  release();
  await waitFor(() => expect(first).toBeEnabled());
  fireEvent.click(first);
  release = stallReads();
  void queryClient.invalidateQueries();
  await waitFor(() => expect(confirmButton(dialog)).toBeDisabled());
  release();
  await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
});

test("neither button sends while the network is gone, and the reason is said", async () => {
  const { dialog, queryClient } = await openDialog({ rows: { now: [ZALO, SMS] } });
  fireEvent.click(await zaloButton(dialog));
  goOffline();
  void queryClient.invalidateQueries();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không tải được số người nhận và chi phí. Kiểm tra mạng rồi mở lại.",
  );
  expect(confirmButton(dialog)).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Quay lại" }));
  expect(await zaloButton(dialog)).toBeDisabled();
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Kiểm tra mạng rồi mở lại.");
});

test("after a lost answer nothing is sent again before the server tells what became of it", async () => {
  const rows = { now: [ZALO, SMS] as unknown[] };
  const posts: Post[] = [];
  const { dialog } = await openDialog({
    rows,
    posts,
    answer: () => {
      rows.now = [{ ...ZALO, send: SEND }, SMS]; // it went through
      throw new TypeError("Failed to fetch");
    },
  });
  fireEvent.click(await zaloButton(dialog));
  const release = stallReads();
  const confirm = confirmButton(dialog);
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không nhận được trả lời của máy chủ nên chưa rõ đã gửi hay chưa.",
  );
  expect(within(dialog).queryByRole("button", { name: /^Gửi/ })).not.toBeInTheDocument();
  expect(dialog).not.toHaveTextContent("42.600");
  release();
  expect(await within(dialog).findByText("Đang chờ gửi, chưa gửi tin nào")).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: /^Gửi/ })).not.toBeInTheDocument();
  expect(posts).toHaveLength(1);
});

test("a server's failure is not taken for a refusal", async () => {
  const { dialog } = await openDialog({
    rows: { now: [ZALO, SMS] },
    answer: () => ({ status: 502 }),
  });
  fireEvent.click(await zaloButton(dialog));
  fireEvent.click(confirmButton(dialog));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("chưa rõ đã gửi hay chưa");
});

test("the second press of a double click, which lands on the confirmation, does not give it", async () => {
  const posts: Post[] = [];
  const { dialog } = await openDialog({ rows: { now: [ZALO, SMS] }, posts });
  fireEvent.click(await zaloButton(dialog), { detail: 1 });
  fireEvent.click(confirmButton(dialog), { detail: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(posts).toEqual([]);
  expect(confirmButton(dialog)).toBeEnabled();
});

test("two presses send once, and the dialog stays while the request is on its way", async () => {
  const slow = later();
  const posts: Post[] = [];
  const rows = { now: [ZALO, SMS] as unknown[] };
  const { dialog } = await openDialog({
    rows,
    posts,
    answer: () => slow.reply,
  });
  fireEvent.click(await zaloButton(dialog));
  const confirm = confirmButton(dialog);
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(posts).toHaveLength(1));
  await waitFor(() => expect(confirm).toBeDisabled());
  expect(within(dialog).getByRole("button", { name: "Quay lại" })).toBeDisabled();
  expect(within(dialog).queryByRole("button", { name: "Đóng" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  rows.now = [{ ...ZALO, send: SEND }, SMS];
  slow.answer({ status: 201, body: SEND });
  expect(await within(dialog).findByText("Đang chờ gửi, chưa gửi tin nào")).toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(posts).toHaveLength(1);
  expect(screen.getByRole("button", { name: /^Gửi thêm qua Zalo/ })).toHaveFocus();
});

test("each result is named for what is known of it, never as sent or arrived when it is not", async () => {
  const done = {
    ...SEND,
    status: "done",
    cost: 42000,
    messages: { queued: 0, sending: 0, sent: 100, delivered: 30, failed: 10, skipped: 2 },
  };
  const { dialog } = await openDialog({ rows: { now: [{ ...ZALO, send: done }, SMS] } });
  expect(await within(dialog).findByText("Đã xử lý hết các tin")).toBeInTheDocument();
  expect(
    within(dialog)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "30 tin đã đến máy",
    "100 tin được dịch vụ gửi tin nhận, chưa báo đến máy",
    "10 tin không gửi được hoặc chưa rõ kết quả",
    "2 tin bị bỏ qua, không tính tiền",
  ]);
  expect(dialog).toHaveTextContent("Chi phí tính đến nay 42.000 đ.");
});

test.each([
  ["off", { enabled: false }, "Kênh đang tắt. Ban giám hiệu bật được ở phần Thiết lập."],
  [
    "without anyone who gets it",
    { recipients: 0, estimated_cost: 0 },
    "Chưa có phụ huynh nào nhận được, 9 không có số điện thoại, 12 chưa đồng ý nhận.",
  ],
  ["over what is left", { remaining: 42599 }, "Vượt hạn mức còn lại của tháng nên không gửi được."],
])("a channel %s offers no send and says why", async (_name, over, text) => {
  const { dialog } = await openDialog({ rows: { now: [{ ...ZALO, ...over }, SMS] } });
  await waitFor(() => expect(dialog).toHaveTextContent(text));
  expect(within(dialog).queryByRole("button", { name: /^Gửi/ })).not.toBeInTheDocument();
});

test.each([
  ["not connected any more", { connected: false }, "Trường chưa kết nối dịch vụ gửi tin."],
  ["off", { enabled: false }, "Kênh đang tắt. Ban giám hiệu bật được ở phần Thiết lập."],
])("a channel that is %s says so also while messages wait", async (_name, over, text) => {
  const { dialog } = await openDialog({
    rows: {
      now: [
        { ...ZALO, ...over, send: SEND },
        { ...ZALO, channel: "sms" },
      ],
    },
  });
  expect(await within(dialog).findByText("142 tin đang chờ gửi")).toBeInTheDocument();
  expect(within(dialog).getByRole("region", { name: "Zalo" })).toHaveTextContent(text);
});

test("a send whose messages were all skipped does not say that it waits", async () => {
  // As it is from the turning off until its next turn, in the morning.
  const off = { ...SEND, cost: 0, messages: { ...NONE, skipped: 142 } };
  const { dialog } = await openDialog({
    rows: { now: [{ ...ZALO, enabled: false, send: off }, SMS] },
  });
  expect(await within(dialog).findByText("Đã xử lý hết các tin")).toBeInTheDocument();
  expect(dialog).toHaveTextContent("142 tin bị bỏ qua, không tính tiền");
  expect(dialog).toHaveTextContent("Chi phí tính đến nay 0 đ.");
  expect(dialog).not.toHaveTextContent("Đang chờ gửi");
});

test("a send that fits exactly is offered", async () => {
  const { dialog } = await openDialog({ rows: { now: [{ ...ZALO, remaining: 42600 }, SMS] } });
  expect(await zaloButton(dialog)).toBeEnabled();
});

test("a large school's numbers are written with points, as its amounts are", async () => {
  const many = { ...ZALO, recipients: 1342, estimated_cost: 402600, remaining: 5000000 };
  const { dialog } = await openDialog({ rows: { now: [many, SMS] } });
  fireEvent.click(await zaloButton(dialog));
  expect(dialog).toHaveTextContent("1.342 phụ huynh sẽ nhận");
  expect(dialog).toHaveTextContent("402.600 đ. Tháng này còn 5.000.000 đ.");
  expect(within(dialog).getByRole("button", { name: "Gửi cho 1.342 phụ huynh" })).toBeEnabled();
});

test("without a provider the dialog says so once and offers nothing", async () => {
  const { dialog } = await openDialog({ rows: { now: [{ ...SMS, channel: "zalo" }, SMS] } });
  expect(await within(dialog).findByText("Trường chưa kết nối dịch vụ gửi tin.")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: /^Gửi/ })).not.toBeInTheDocument();
});

test("a send refused for the limit may be asked for again", async () => {
  const refused = { ...SEND, status: "refused_limit", cost: 0, messages: NONE };
  const { dialog } = await openDialog({ rows: { now: [{ ...ZALO, send: refused }, SMS] } });
  expect(await zaloButton(dialog)).toBeEnabled();
  expect(dialog).toHaveTextContent("Không gửi vì vượt hạn mức tháng");
});

test("whatever else an answer may hold, no Guardian's name or number is shown", async () => {
  const to = [{ name: "Phạm Văn Kín", phone: "0912000101" }];
  const send = { ...SEND, to, messages: { ...SEND.messages, to } };
  const { dialog } = await openDialog({
    rows: {
      now: [
        { ...ZALO, to, send },
        { ...SMS, to },
      ],
    },
  });
  await within(dialog).findByText("Đang chờ gửi, chưa gửi tin nào");
  expect(document.body).not.toHaveTextContent(/Phạm Văn Kín|\d{7,}/);
});

test("figures that cannot be read are said so, and nothing can be sent", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { dialog } = await openDialog({ rows: { now: 500 } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Không tải được số người nhận và chi phí. Kiểm tra mạng rồi mở lại.",
    );
    expect(within(dialog).queryByRole("button", { name: /^Gửi/ })).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("a refused read is not blamed on the network", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { dialog } = await openDialog({ rows: { now: 403 } });
    await vi.advanceTimersByTimeAsync(20_000);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Không tải được số người nhận và chi phí.");
    expect(alert).toHaveTextContent("Bạn không còn quyền xem phần này");
    expect(alert).not.toHaveTextContent("mạng");
  } finally {
    vi.useRealTimers();
  }
});

test("figures of an earlier look are not sent when they cannot be read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const rows = { now: [ZALO, SMS] as unknown[] | number };
    const { dialog, queryClient } = await openDialog({ rows });
    expect(await zaloButton(dialog)).toBeEnabled();
    rows.now = 500;
    void queryClient.invalidateQueries();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Không tải được số người nhận và chi phí. Kiểm tra mạng rồi mở lại.",
    );
    expect(await zaloButton(dialog)).toBeDisabled();
  } finally {
    vi.useRealTimers();
  }
});

test("a confirmation is not given on figures that could not be read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const rows = { now: [ZALO, SMS] as unknown[] | number };
    const { dialog, queryClient } = await openDialog({ rows });
    fireEvent.click(await zaloButton(dialog));
    rows.now = 500;
    void queryClient.invalidateQueries();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Không tải được số người nhận và chi phí. Kiểm tra mạng rồi mở lại.",
    );
    expect(confirmButton(dialog)).toBeDisabled();
  } finally {
    vi.useRealTimers();
  }
});

test("only a notice of the member's own reach has the button, and nothing is asked before it is pressed", async () => {
  const sent = [
    { ...SENT, id: 1, title: "Toàn trường" },
    { ...SENT, id: 2, title: "Chủ nhiệm", audience: "homeroom_guardians", school_class_name: "7A" },
    { ...SENT, id: 3, title: "Lớp dạy", audience: "class", school_class_name: "7B" },
    { ...SENT, id: 4, title: "Tổ", audience: "group", subject_group_name: "Toán" },
  ];
  const { calls } = await renderApp(
    "/notices",
    channelsApi({ me: member("homeroom_class"), sent, rows: { now: [] } }),
  );
  await openSent();
  expect(
    screen.getAllByRole("button", { name: /^Gửi thêm/ }).map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Gửi thêm qua Zalo / SMS: Chủ nhiệm"]);
  expect(calls.filter((r) => r.url.includes("/channels/"))).toEqual([]);
});

test("a member without the right to send on a paid channel sees no button", async () => {
  await renderApp("/notices", channelsApi({ me: ME, rows: { now: [] } }));
  await openSent();
  expect(screen.queryByRole("button", { name: /^Gửi thêm/ })).not.toBeInTheDocument();
});
