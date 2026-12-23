import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const member = (access?: string) => ({
  ...ME,
  capabilities: access
    ? [{ action: "school.configure", scopes: [{ kind: "school", access }] }]
    : [],
});

const LEVEL = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  every_scored_at_least: null,
  scored_at_least: null,
  comment_subjects_not_passed_max: null,
  conduct_min: null,
  ...over,
});
const SCHEME = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  period: "semester",
  is_active: true,
  levels: [LEVEL("Giỏi", { every_scored_at_least: 7 })],
  ...over,
});

async function open({
  access = "write",
  schemes = [] as ReturnType<typeof SCHEME>[],
  post = () => ({ status: 201, body: {} }) as Reply | Promise<Reply>,
  patch = () => ({ status: 200, body: {} }) as Reply,
} = {}) {
  const writes: Request[] = [];
  const app = await renderApp("/setup/rating-schemes", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: member(access) };
    if (pathname === "/api/setup/rating-schemes/" && r.method === "GET")
      return { status: 200, body: schemes };
    if (r.method === "POST" && pathname === "/api/setup/rating-schemes/") {
      writes.push(r.clone());
      return post();
    }
    if (r.method === "PATCH" && pathname.startsWith("/api/setup/rating-schemes/")) {
      writes.push(r.clone());
      const reply = patch();
      if (reply.status === 200) schemes = schemes.map((s) => ({ ...s, is_active: false }));
      return reply;
    }
  });
  return { ...app, writes };
}

const card = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("li") as HTMLElement;
const level = (n: number) => within(screen.getByRole("group", { name: `Mức ${n}` }));
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const add = () => fireEvent.click(screen.getByRole("button", { name: "Thêm bộ xếp loại" }));

test("each scheme's conditions are written in words, and a stopped one says so", async () => {
  await open({
    schemes: [
      SCHEME(2, "Khuyến học", { is_active: false }),
      SCHEME(1, "Học bổng", {
        period: "year",
        levels: [
          LEVEL("Xuất sắc", {
            every_scored_at_least: 7,
            scored_at_least: { subjects: 6, score: 8.5 },
            comment_subjects_not_passed_max: 0,
            conduct_min: "fair",
          }),
          LEVEL("Khá giỏi", { comment_subjects_not_passed_max: 2 }),
          LEVEL("Cố gắng", { every_scored_at_least: 0 }),
        ],
      }),
    ],
  });
  const scholarship = await card("Học bổng");
  expect(within(scholarship).getByText("Cả năm · Đang dùng")).toBeInTheDocument();
  expect(
    within(scholarship)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "Xuất sắc: Mọi môn chấm điểm từ 7,0; ít nhất 6 môn chấm điểm từ 8,5; không môn nhận xét nào Chưa đạt; rèn luyện từ Khá",
    "Khá giỏi: Môn nhận xét Chưa đạt nhiều nhất 2",
    "Cố gắng: Mọi môn chấm điểm từ 0,0",
  ]);
  const stopped = await card("Khuyến học");
  expect(within(stopped).getByText("Học kỳ · Đã ngừng dùng")).toBeInTheDocument();
  expect(within(stopped).queryByRole("button")).not.toBeInTheDocument();
  // Those in use come first.
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
    "Học bổng",
    "Khuyến học",
    "Thêm bộ mới",
  ]);
  expect(screen.getByRole("link", { name: "Xếp loại nội bộ" })).toBeInTheDocument();
  expect(screen.getByText(/ban giám hiệu và giáo viên chủ nhiệm/)).toBeInTheDocument();
});

test("the board reads the schemes without a way to change them", async () => {
  await open({ access: "read", schemes: [SCHEME(1, "Học bổng")] });
  await card("Học bổng");
  expect(screen.queryByRole("button", { name: /Ngừng dùng|Thêm/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("a member who cannot read the setup is told so, and nothing is asked", async () => {
  const { calls } = await open({ access: "" });
  expect(await screen.findByText(/không có quyền/)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Xếp loại nội bộ" })).not.toBeInTheDocument();
  expect(calls.map((r) => new URL(r.url).pathname)).not.toContain("/api/setup/rating-schemes/");
});

test("an added scheme sends each level, blank as no condition and 0 as itself", async () => {
  const { writes } = await open();
  expect(await screen.findByText("Chưa có bộ xếp loại nào.")).toBeInTheDocument();
  type(screen.getByRole("textbox", { name: "Tên bộ" }), "Học bổng");
  type(screen.getByRole("combobox", { name: "Xếp theo" }), "year");
  type(level(1).getByRole("textbox", { name: "Tên mức" }), "Xuất sắc");
  type(level(1).getByRole("textbox", { name: "Mọi môn chấm điểm từ" }), "7");
  type(level(1).getByRole("textbox", { name: "Số môn chấm điểm ít nhất" }), "6");
  type(level(1).getByRole("textbox", { name: "Các môn đó từ" }), "8,5");
  type(level(1).getByRole("textbox", { name: "Môn nhận xét Chưa đạt nhiều nhất" }), "0");
  type(level(1).getByRole("combobox", { name: "Rèn luyện từ" }), "good");
  fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
  type(level(2).getByRole("textbox", { name: "Tên mức" }), "Khá giỏi");
  type(level(2).getByRole("textbox", { name: "Mọi môn chấm điểm từ" }), "0");
  add();
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(await writes[0]?.json()).toEqual({
    name: "Học bổng",
    period: "year",
    levels: [
      LEVEL("Xuất sắc", {
        every_scored_at_least: 7,
        scored_at_least: { subjects: 6, score: 8.5 },
        comment_subjects_not_passed_max: 0,
        conduct_min: "good",
      }),
      LEVEL("Khá giỏi", { every_scored_at_least: 0 }),
    ],
  });
  expect(await screen.findByRole("status")).toHaveTextContent("Đã thêm");
  expect(screen.getByRole("textbox", { name: "Tên bộ" })).toHaveValue("");
});

test("the form is locked while a save is in flight", async () => {
  let release: (reply: Reply) => void = () => {};
  const held = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  const { writes } = await open({ post: () => held });
  const name = await screen.findByRole("textbox", { name: "Tên bộ" });
  fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
  add();
  await waitFor(() => expect(writes).toHaveLength(1));
  const controls = [
    name,
    screen.getByRole("combobox", { name: "Xếp theo" }),
    level(1).getByRole("textbox", { name: "Tên mức" }),
    level(1).getByRole("combobox", { name: "Rèn luyện từ" }),
    screen.getByRole("button", { name: "Bỏ mức 1" }),
    screen.getByRole("button", { name: "Thêm mức" }),
  ];
  for (const control of controls) expect(control).toBeDisabled();
  release({ status: 201, body: {} });
  expect(await screen.findByRole("status")).toHaveTextContent("Đã thêm");
  expect(name).toBeEnabled();
  expect(screen.getByRole("button", { name: "Thêm mức" })).toBeEnabled();
});

test("an added level takes the focus at its name", async () => {
  await open();
  await screen.findByRole("textbox", { name: "Tên bộ" });
  fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
  expect(level(2).getByRole("textbox", { name: "Tên mức" })).toHaveFocus();
});

test("a removed level is not sent, and the focus goes to Thêm mức", async () => {
  const { writes } = await open();
  await screen.findByRole("textbox", { name: "Tên bộ" });
  for (const [i, name] of ["Giỏi", "Khá", "Đạt"].entries()) {
    if (i > 0) fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
    type(level(i + 1).getByRole("textbox", { name: "Tên mức" }), name);
    type(level(i + 1).getByRole("textbox", { name: "Mọi môn chấm điểm từ" }), String(8 - i));
  }
  fireEvent.click(screen.getByRole("button", { name: "Bỏ mức 2" }));
  expect(screen.getByRole("button", { name: "Thêm mức" })).toHaveFocus();
  add();
  await waitFor(() => expect(writes).toHaveLength(1));
  expect((await writes[0]?.json())?.levels).toEqual([
    LEVEL("Giỏi", { every_scored_at_least: 8 }),
    LEVEL("Đạt", { every_scored_at_least: 6 }),
  ]);
});

test("what is not a number, and half a pair, are sent to be refused, not dropped", async () => {
  const { writes } = await open();
  await screen.findByRole("textbox", { name: "Tên bộ" });
  type(level(1).getByRole("textbox", { name: "Mọi môn chấm điểm từ" }), "bảy");
  type(level(1).getByRole("textbox", { name: "Số môn chấm điểm ít nhất" }), "6");
  add();
  await waitFor(() => expect(writes).toHaveLength(1));
  const sent = await writes[0]?.json();
  expect(sent?.levels[0]).toMatchObject({
    every_scored_at_least: "bảy",
    scored_at_least: { subjects: 6, score: null },
  });
});

const REFUSED = {
  name: ["This field may not be blank."],
  levels: {
    "1": {
      name: ["duplicate"],
      every_scored_at_least: ["A valid number is required."],
      scored_at_least: {
        subjects: ["This field may not be null."],
        score: ["Ensure this value is less than or equal to 10."],
      },
      comment_subjects_not_passed_max: ["A valid integer is required."],
    },
    "2": { non_field_errors: ["no_condition"] },
  },
};

test("a refused level shows each problem at its field and focuses the first", async () => {
  await open({ post: () => ({ status: 400, body: REFUSED }) });
  await screen.findByRole("textbox", { name: "Tên bộ" });
  fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
  fireEvent.click(screen.getByRole("button", { name: "Thêm mức" }));
  add();
  const name = screen.getByRole("textbox", { name: "Tên bộ" });
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).toHaveAccessibleDescription("Cần nhập tên bộ, tối đa 100 ký tự.");
  const second = level(2);
  const field = (label: string) => second.getByRole("textbox", { name: label });
  const score = "Nhập điểm từ 0 đến 10, tối đa một chữ số thập phân.";
  expect(field("Tên mức")).toHaveAccessibleDescription("Đã có mức trùng tên ở trên.");
  expect(field("Mọi môn chấm điểm từ")).toHaveAccessibleDescription(score);
  expect(field("Số môn chấm điểm ít nhất")).toHaveAccessibleDescription("Nhập số môn từ 1 đến 30.");
  expect(field("Các môn đó từ")).toHaveAccessibleDescription(score);
  expect(field("Môn nhận xét Chưa đạt nhiều nhất")).toHaveAccessibleDescription(
    "Nhập số từ 0 đến 30.",
  );
  expect(
    level(3).getByRole("textbox", { name: "Mọi môn chấm điểm từ" }),
  ).toHaveAccessibleDescription("Mức này cần ít nhất một điều kiện.");
  expect(level(1).getByRole("textbox", { name: "Tên mức" })).not.toBeInvalid();
  // The errors are keyed by position: removing a level would move them to another.
  fireEvent.click(screen.getByRole("button", { name: "Bỏ mức 1" }));
  expect(level(1).getByRole("textbox", { name: "Tên mức" })).not.toBeInvalid();
  expect(screen.queryByText("Đã có mức trùng tên ở trên.")).not.toBeInTheDocument();
});

test("a name another active scheme has is refused at the name", async () => {
  await open({
    post: () => ({ status: 400, body: { constraint: ["ratingscheme_active_name_key"] } }),
  });
  const name = await screen.findByRole("textbox", { name: "Tên bộ" });
  add();
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).toHaveAccessibleDescription("Đang có một bộ khác dùng tên này.");
});

test("a server error is not read as a refusal of what was typed", async () => {
  await open({ post: () => ({ status: 500 }) });
  const name = await screen.findByRole("textbox", { name: "Tên bộ" });
  type(name, "Học bổng");
  add();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ");
  expect(name).not.toBeInvalid();
  expect(name).toHaveValue("Học bổng");
});

test("Ngừng dùng asks first, and only then stops the scheme", async () => {
  const { writes } = await open({ schemes: [SCHEME(1, "Học bổng")] });
  fireEvent.click(await screen.findByRole("button", { name: "Ngừng dùng Học bổng" }));
  const dialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(dialog().getByRole("button", { name: "Hủy" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Ngừng dùng Học bổng" }));
  fireEvent.click(dialog().getByRole("button", { name: "Ngừng dùng" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(writes[0]?.url).toMatch(/\/api\/setup\/rating-schemes\/1\/$/);
  expect(await writes[0]?.json()).toEqual({ is_active: false });
  expect(screen.getByText("Học kỳ · Đã ngừng dùng")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: "Học bổng" })).toHaveFocus();
});

test("a stop the server did not confirm says so and keeps the scheme in use", async () => {
  await open({ schemes: [SCHEME(1, "Học bổng")], patch: () => ({ status: 500 }) });
  fireEvent.click(await screen.findByRole("button", { name: "Ngừng dùng Học bổng" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Ngừng dùng" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("Chưa ngừng được");
  expect(screen.getByText("Học kỳ · Đang dùng")).toBeInTheDocument();
});
