import { configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { countDrafts } from "@/lib/drafts";
import { ME, type Reply, renderApp, stallReads } from "./render-app";

// Role queries walk a whole grid in jsdom, which is slow.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const COLUMNS = [
  { id: 1, kind: "mid_level", index: 1, released_at: null },
  { id: 2, kind: "mid_test", index: 1, released_at: null },
  { id: 3, kind: "end_level", index: 1, released_at: null },
  { id: 4, kind: "end_test", index: 1, released_at: null },
];
const COMMENT = (id: number, text: string) => ({
  id,
  text,
  by_name: "Cô Hoa",
  at: "2026-11-04T15:40:00Z",
});
const ROW = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  in_class: true,
  left_on: null,
  can_carry: false,
  arrival: null,
  carried: [],
  cells: [],
  averages: null,
  comment: null,
  ...over,
});
const LEVEL_CELL = {
  column: 1,
  entry: 90,
  value: null,
  result: "done",
  changed_after_release: false,
};

function DETAIL(over: Record<string, unknown> = {}) {
  return {
    id: 7,
    school_year: 1,
    term: 1,
    term_name: "HK I",
    subject: 2,
    subject_name: "Tiếng Việt",
    assessment: "scored",
    form: "primary",
    school_class: 5,
    class_name: "4A",
    status: "draft",
    opened_at: "2026-11-04T08:00:00+07:00",
    profile_source: "Circular 27/2020/TT-BGDĐT",
    can_enter: true,
    steps: [],
    return_comment: null,
    semester_locked: false,
    can: [],
    columns: COLUMNS,
    students: [
      ROW(11, "An"),
      ROW(12, "Bảo", { cells: [LEVEL_CELL], comment: COMMENT(40, "Chăm đọc") }),
      ROW(13, "Cường", { in_class: false, comment: COMMENT(41, "Đọc tốt") }),
    ],
    ...over,
  };
}

/** A secondary book with one student and one column. */
const SECONDARY = (over: Record<string, unknown> = {}) => ({
  form: "secondary",
  columns: [{ id: 1, kind: "regular", index: 1, released_at: null }],
  students: [ROW(11, "An")],
  ...over,
});

/** The gradebook API: `server.detail` is what a GET answers; every write is kept (cloned). */
function primary(
  over: Record<string, unknown> = {},
  reply: (r: Request) => Reply | undefined = () => undefined,
) {
  const server = { detail: DETAIL(over), writes: [] as Request[] };
  const handler = (r: Request): Reply | undefined => {
    const { pathname } = new URL(r.url);
    if (r.method !== "GET") server.writes.push(r.clone());
    const special = reply(r);
    if (special) return special;
    if (pathname === "/api/setup/gradebooks/7/") return { status: 200, body: server.detail };
    if (pathname === "/api/auth/me/") return { status: 200, body: ME };
  };
  return { server, handler };
}

const level = (name: string | RegExp) =>
  screen.findByRole("combobox", { name }) as Promise<HTMLSelectElement>;
const score = (name: string) => screen.findByRole("textbox", { name }) as Promise<HTMLInputElement>;
const comment = (name: string) =>
  screen.findByRole("textbox", { name: `Nhận xét, ${name}` }) as Promise<HTMLTextAreaElement>;
const saveComments = () => screen.getByRole("button", { name: "Lưu nhận xét" });

test("a Primary book has Giữa kỳ and Cuối kỳ, each with Mức and Điểm, and no average", async () => {
  await renderApp("/gradebook/7", primary().handler);
  await level("An, Mức giữa kỳ");
  const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
  expect(headers.slice(0, 3)).toEqual(["Học sinh", "Giữa kỳ", "Cuối kỳ"]);
  expect(headers.slice(3).map((h) => h?.replace("Công bố cột", ""))).toEqual([
    "Mức",
    "Điểm",
    "Mức",
    "Điểm",
  ]);
  expect(await score("An, Điểm cuối kỳ")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Công bố cột Mức giữa kỳ" })).toBeInTheDocument();
});

test("a level cell takes t, h or c from the keyboard, and a shortcut types nothing", async () => {
  await renderApp("/gradebook/7", primary().handler);
  const an = await level("An, Mức giữa kỳ");
  fireEvent.keyDown(an, { key: "c", metaKey: true });
  fireEvent.keyDown(an, { key: "h", altKey: true, code: "KeyH" });
  fireEvent.keyDown(an, { key: "t", ctrlKey: true });
  expect(an).toHaveValue("");
  fireEvent.keyDown(an, { key: "t" });
  expect(an).toHaveValue("well_done");
  expect(an).toHaveAccessibleName("An, Mức giữa kỳ: Hoàn thành tốt");
  fireEvent.keyDown(an, { key: "H" });
  expect(an).toHaveValue("done");
  fireEvent.keyDown(an, { key: "c" });
  expect(an).toHaveValue("not_done");
  expect([...an.options].map((o) => o.textContent)).toEqual(["", "T", "H", "C"]);
  expect(screen.getByText("Chưa lưu 1 ô")).toBeInTheDocument();
});

test.each(["scored", "comment_only"])(
  "a save sends a level as a result and a test as a value (%s subject)",
  async (assessment) => {
    const { server, handler } = primary({ assessment }, (r) =>
      r.method === "PUT" ? { status: 200, body: { cells: [] } } : undefined,
    );
    await renderApp("/gradebook/7", handler);
    fireEvent.change(await level("An, Mức giữa kỳ"), { target: { value: "well_done" } });
    fireEvent.change(await score("An, Điểm giữa kỳ"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(await server.writes[0]?.json()).toEqual({
      cells: [
        { column: 1, student: 11, value: null, result: "well_done", expected: null },
        { column: 2, student: 11, value: 9, expected: null },
      ],
    });
  },
);

test("a test score that is no whole number is refused on its cell, and stays typed", async () => {
  const { handler } = primary({}, (r) =>
    r.method === "PUT"
      ? {
          status: 400,
          body: { cells: [{ column: 2, student: 11, code: "not_a_test_score", current: null }] },
        }
      : undefined,
  );
  await renderApp("/gradebook/7", handler);
  const an = await score("An, Điểm giữa kỳ");
  fireEvent.change(an, { target: { value: "7,5" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByText("Điểm kiểm tra là số nguyên từ 1 đến 10.")).toBeInTheDocument();
  expect(an).toHaveValue("7,5");
  expect(an).toHaveAttribute("aria-invalid", "true");
});

test("a conflict on a level cell names both levels", async () => {
  const { handler } = primary({}, (r) =>
    r.method === "PUT"
      ? {
          status: 400,
          body: {
            cells: [
              {
                column: 1,
                student: 12,
                code: "conflict",
                current: {
                  entry: 95,
                  value: null,
                  result: "well_done",
                  entered_by_name: "Cô Hoa",
                  entered_at: "2026-11-04T15:40:00Z",
                },
              },
            ],
          },
        }
      : undefined,
  );
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await level("Bảo, Mức giữa kỳ: Hoàn thành"), { target: { value: "not_done" } });
  fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
  expect(await screen.findByText("Hiện có: T")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Ô bị lưu trước" })).toHaveTextContent(
    /có người vừa lưu T .*Bạn đã nhập C\./,
  );
  const keep = screen.getByRole("button", { name: "Giữ mức của tôi, Bảo Mức giữa kỳ" });
  expect(keep).toHaveTextContent("Giữ mức của tôi");
  expect(
    screen.getByRole("button", { name: "Dùng mức đang có, Bảo Mức giữa kỳ" }),
  ).toHaveTextContent("Dùng mức đang có");
});

test("an arrow moves on from a level select and leaves its level", async () => {
  await renderApp("/gradebook/7", primary().handler);
  const test = await score("An, Điểm giữa kỳ");
  test.focus();
  fireEvent.keyDown(test, { key: "ArrowRight" });
  const an = await level("An, Mức cuối kỳ");
  expect(an).toHaveFocus();
  // Not left to the select, where it would pick the next level.
  expect(fireEvent.keyDown(an, { key: "ArrowDown" })).toBe(false);
  expect(await level("Bảo, Mức cuối kỳ")).toHaveFocus();
  expect(an).toHaveValue("");
});

test("Alt+arrow and Space stay with a level select", async () => {
  await renderApp("/gradebook/7", primary().handler);
  const an = await level("An, Mức giữa kỳ");
  an.focus();
  expect(fireEvent.keyDown(an, { key: "ArrowDown", altKey: true })).toBe(true);
  expect(fireEvent.keyDown(an, { key: " " })).toBe(true);
  expect(an).toHaveFocus();
});

test("a Đ/CĐ select of a secondary book keeps its own arrows", async () => {
  await renderApp("/gradebook/7", primary(SECONDARY({ assessment: "comment_only" })).handler);
  const an = await level("An, TX1");
  an.focus();
  expect(fireEvent.keyDown(an, { key: "ArrowDown" })).toBe(true);
  expect(an).toHaveFocus();
});

test.each([
  [
    "Circular 27/2020/TT-BGDĐT, amended by 89/2026",
    "Thông tư 27/2020/TT-BGDĐT, sửa đổi bởi 89/2026",
  ],
  ["Circular 22/2021/TT-BGDĐT (20 Jul 2021)", "Thông tư 22/2021/TT-BGDĐT (20/07/2021)"],
])("the header words the source %s in Vietnamese", async (source, words) => {
  await renderApp("/gradebook/7", primary({ profile_source: source }).handler);
  expect(
    await screen.findByText(new RegExp(`theo ${words.replace(/[()]/g, "\\$&")}$`)),
  ).toBeVisible();
});

test("leaving with cells and comments unsaved asks once and names both", async () => {
  const app = await renderApp("/gradebook/7", primary().handler);
  fireEvent.change(await score("An, Điểm giữa kỳ"), { target: { value: "9" } });
  fireEvent.change(await comment("An"), { target: { value: "Nháp" } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("link", { name: "Các sổ điểm" }));
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(confirm.mock.calls).toEqual([
    [
      "Còn 1 ô và 1 nhận xét chưa lưu. Những gì đã nhập còn trong bản nháp trên máy này, nhưng chưa được lưu. Rời trang?",
    ],
  ]);
  expect(app.history.location.pathname).toBe("/gradebook/7");
});

test("signing out counts unsaved comments apart from cells", async () => {
  await renderApp("/gradebook/7", primary().handler);
  fireEvent.change(await score("An, Điểm giữa kỳ"), { target: { value: "9" } });
  fireEvent.change(await comment("An"), { target: { value: "Nháp" } });
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(2));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  expect(confirm).toHaveBeenCalledWith(
    "Còn 1 ô và 1 nhận xét chưa lưu trên máy này. Đăng xuất sẽ xóa chúng. Đăng xuất?",
  );
});

test("a comment refused as newer says so when the book cannot be loaded again", async () => {
  let down = false;
  const { server, handler } = primary({}, (r) => {
    if (r.method === "PUT") {
      down = true;
      return { status: 400, body: { comments: [{ student: 12, code: "changed_meanwhile" }] } };
    }
    if (down && new URL(r.url).pathname === "/api/setup/gradebooks/7/") return { status: 500 };
  });
  const { queryClient } = await renderApp("/gradebook/7", handler);
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const bao = await comment("Bảo");
  fireEvent.change(bao, { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  expect(await screen.findByText("Đã có nhận xét mới hơn.")).toBeInTheDocument();
  expect(bao).toHaveValue("Của tôi");
  expect(bao).toHaveAccessibleDescription("Đã có nhận xét mới hơn.");
  expect(bao).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("Lỗi 1 học sinh")).toBeInTheDocument();
  await waitFor(() => expect(bao).toHaveFocus());
  // Saving again is how the person asks again: it is not held back.
  fireEvent.click(saveComments());
  await waitFor(() => expect(server.writes).toHaveLength(2));
});

test.each([
  ["submitted", { status: "submitted" }],
  ["locked", { semester_locked: true }],
])("typed comments of a book %s elsewhere are said to be in the draft", async (_, over) => {
  const { server, handler } = primary();
  const { queryClient } = await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("An"), { target: { value: "Của tôi" } });
  server.detail = DETAIL(over);
  await queryClient.invalidateQueries();
  const section = screen.getByRole("region", { name: "Nhận xét" });
  expect(
    await within(section).findByText("Những gì chưa lưu còn trong bản nháp trên máy này."),
  ).toBeInTheDocument();
  expect(countDrafts(ME.account.id)).toBe(1);
});

test("a refused comment save that names the draft is not followed by a second mention", async () => {
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({ status: "submitted" });
    return { status: 400, body: { gradebook: ["not_draft"] } };
  });
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("An"), { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
  expect(screen.getAllByText(/bản nháp trên máy này/)).toHaveLength(1);
});

test("a comment save whose answer is lost is said at once, and holds the comments until read again", async () => {
  const { handler } = primary({}, (r) => (r.method === "PUT" ? { status: 504 } : undefined));
  await renderApp("/gradebook/7", handler);
  const an = await comment("An");
  fireEvent.change(an, { target: { value: "Viết cẩn thận" } });
  const release = stallReads();
  fireEvent.click(saveComments());
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  const discard = screen.getByRole("button", { name: "Bỏ thay đổi nhận xét, An" });
  expect(an).toBeDisabled();
  expect(discard).toBeDisabled();
  expect(saveComments()).toBeDisabled();
  release();
  await waitFor(() => expect(an).toBeEnabled());
  expect(discard).toBeEnabled();
  expect(saveComments()).toBeEnabled();
});

test("a read-only level cell names its level", async () => {
  await renderApp("/gradebook/7", primary({ can_enter: false }).handler);
  expect(await screen.findByText("Bảo, Mức giữa kỳ: Hoàn thành")).toBeInTheDocument();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

test("a refused submit marks an empty level cell as a missing level", async () => {
  const { handler } = primary({ can: ["submit"] }, (r) =>
    new URL(r.url).pathname === "/api/setup/gradebooks/7/submit/"
      ? { status: 400, body: { cells: [{ column: 1, student: 11, code: "incomplete" }] } }
      : undefined,
  );
  await renderApp("/gradebook/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Nộp sổ" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Nộp sổ" }));
  expect(await screen.findByText("Chưa có mức")).toBeInTheDocument();
});

test("the submit dialog says how many students have no comment, and typed ones must be saved first", async () => {
  const { handler } = primary({ can: ["submit"] });
  await renderApp("/gradebook/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Nộp sổ" }));
  const dialog = await screen.findByRole("dialog");
  // Cường has left: only An is counted.
  expect(within(dialog).getByText("Còn 1 học sinh chưa có nhận xét.")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Hủy" }));
  fireEvent.change(await comment("An"), { target: { value: "Viết cẩn thận" } });
  expect(screen.getByRole("button", { name: "Nộp sổ" })).toBeDisabled();
});

test("saving comments sends each typed one with the comment last seen", async () => {
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({
      students: [
        ROW(11, "An", { comment: COMMENT(50, "Viết cẩn thận") }),
        ROW(12, "Bảo", { comment: COMMENT(51, "") }),
      ],
    });
    return { status: 200, body: server.detail };
  });
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("An"), { target: { value: " Viết cẩn thận " } });
  fireEvent.change(await comment("Bảo"), { target: { value: "" } });
  expect(screen.getByText("Chưa lưu 2 nhận xét")).toBeInTheDocument();
  fireEvent.click(saveComments());
  await waitFor(() => expect(server.writes).toHaveLength(1));
  expect(new URL(server.writes[0]?.url ?? "").pathname).toBe("/api/setup/gradebooks/7/comments/");
  expect(await server.writes[0]?.json()).toEqual({
    comments: [
      { student: 11, text: "Viết cẩn thận", expected: null },
      { student: 12, text: "", expected: 40 },
    ],
  });
  await waitFor(async () => expect(await comment("An")).toHaveValue("Viết cẩn thận"));
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a comment someone else saved meanwhile shows beside the typed one, which can be kept", async () => {
  let refuse = true;
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    if (!refuse) return { status: 200, body: server.detail };
    server.detail = DETAIL({
      students: [ROW(12, "Bảo", { comment: COMMENT(60, "Của cô Hoa") })],
    });
    return { status: 400, body: { comments: [{ student: 12, code: "changed_meanwhile" }] } };
  });
  await renderApp("/gradebook/7", handler);
  const bao = await comment("Bảo");
  fireEvent.change(bao, { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  expect(await screen.findByText(/Đã có nhận xét mới hơn: Của cô Hoa/)).toBeInTheDocument();
  expect(bao).toHaveValue("Của tôi");
  expect(bao).toHaveAttribute("aria-invalid", "true");
  await waitFor(() => expect(bao).toHaveFocus());
  // The save holds until the person chooses.
  fireEvent.click(saveComments());
  expect(server.writes).toHaveLength(1);
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Giữ của tôi, Bảo" }));
  fireEvent.click(saveComments());
  await waitFor(() => expect(server.writes).toHaveLength(2));
  expect(await server.writes[1]?.json()).toEqual({
    comments: [{ student: 12, text: "Của tôi", expected: 60 }],
  });
});

test("a typed comment is kept as a draft, offered after a reload and asked about on leaving", async () => {
  const first = await renderApp("/gradebook/7", primary().handler);
  fireEvent.change(await comment("An"), { target: { value: "Nháp" } });
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(1));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("link", { name: "Các sổ điểm" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("nhận xét")));
  expect(first.history.location.pathname).toBe("/gradebook/7");

  const { cleanup } = await import("@testing-library/react");
  cleanup();
  await renderApp("/gradebook/7", primary().handler);
  const banner = await screen.findByRole("region", { name: "Bản nháp nhận xét chưa lưu" });
  expect(await comment("An")).toHaveValue("");
  fireEvent.click(within(banner).getByRole("button", { name: "Khôi phục" }));
  expect(await comment("An")).toHaveValue("Nháp");
});

test("taking the newer comment keeps the focus on that student", async () => {
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({ students: [ROW(12, "Bảo", { comment: COMMENT(60, "Của cô Hoa") })] });
    return { status: 400, body: { comments: [{ student: 12, code: "changed_meanwhile" }] } };
  });
  await renderApp("/gradebook/7", handler);
  const bao = await comment("Bảo");
  fireEvent.change(bao, { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  const take = await screen.findByRole("button", { name: "Dùng nhận xét đang có, Bảo" });
  // The refusal moves the focus to the field first; then the person goes to the button.
  await waitFor(() => expect(bao).toHaveFocus());
  take.focus();
  fireEvent.click(take);
  expect(bao).toHaveValue("Của cô Hoa");
  expect(bao).toHaveFocus();
});

test("a comment for a student who left meanwhile says so, shows what was typed and takes the focus", async () => {
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({ students: [ROW(12, "Bảo", { in_class: false })] });
    return { status: 400, body: { comments: [{ student: 12, code: "not_enrolled" }] } };
  });
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("Bảo"), { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  expect(
    await screen.findByText("Học sinh không còn trong lớp. Bạn đã nhập: Của tôi"),
  ).toBeInTheDocument();
  const drop = screen.getByRole("button", { name: "Bỏ thay đổi nhận xét, Bảo" });
  await waitFor(() => expect(drop).toHaveFocus());
  fireEvent.click(drop);
  expect(screen.getByText("Đã lưu", { selector: "section[aria-labelledby] [role=status]" }));
});

test("a student no longer listed is named, and their typed comment no longer holds the book", async () => {
  const { server, handler } = primary({ can: ["submit"] }, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({ can: ["submit"], students: [ROW(11, "An")] });
    return { status: 400, body: { comments: [{ student: 12, code: "not_enrolled" }] } };
  });
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("Bảo"), { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  expect(
    await screen.findByText(/Không còn trong lớp nên chưa lưu được: Bảo\./),
  ).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Nộp sổ" })).toBeEnabled());
});

test("a refused student's name takes the focus however slowly the gradebook is read", async () => {
  const { server, handler } = primary({}, (r) => {
    if (r.method !== "PUT") return undefined;
    server.detail = DETAIL({ students: [ROW(11, "An")] });
    return { status: 400, body: { comments: [{ student: 12, code: "not_enrolled" }] } };
  });
  await renderApp("/gradebook/7", async (r) => {
    if (server.writes.length && r.method === "GET")
      await new Promise((resolve) => setTimeout(resolve, 300));
    return handler(r);
  });
  fireEvent.change(await comment("Bảo"), { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  const note = await screen.findByText(/Không còn trong lớp nên chưa lưu được: Bảo\./);
  await waitFor(() => expect(document.activeElement).toContainElement(note));
  expect(document.activeElement).not.toBe(document.body);
});

test.each([
  ["semester_locked", "Học kỳ đã khóa nên chưa lưu được."],
  ["not_draft", "Sổ đã nộp nên chưa lưu được."],
])("a comment save refused as %s says so and keeps the draft", async (code, words) => {
  const { handler } = primary({}, (r) =>
    r.method === "PUT" ? { status: 400, body: { gradebook: [code] } } : undefined,
  );
  await renderApp("/gradebook/7", handler);
  fireEvent.change(await comment("An"), { target: { value: "Của tôi" } });
  fireEvent.click(saveComments());
  expect(await screen.findByRole("alert")).toHaveTextContent(words);
  expect(countDrafts(ME.account.id)).toBe(1);
});

test("a submitted book shows comments read only", async () => {
  await renderApp("/gradebook/7", primary({ status: "submitted" }).handler);
  const section = await screen.findByRole("region", { name: "Nhận xét" });
  expect(within(section).getByText("Chăm đọc")).toBeInTheDocument();
  expect(within(section).getByText("Chưa có nhận xét.")).toBeInTheDocument();
  expect(within(section).queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu nhận xét" })).not.toBeInTheDocument();
});

test("a Primary book of a class with no student has no empty comment section", async () => {
  await renderApp("/gradebook/7", primary({ students: [] }).handler);
  await screen.findByText("Chưa có học sinh nào trong lớp trong học kỳ này.");
  expect(screen.queryByRole("region", { name: "Nhận xét" })).not.toBeInTheDocument();
});

test("a secondary book has no comment section", async () => {
  await renderApp("/gradebook/7", primary(SECONDARY()).handler);
  await score("An, TX1");
  expect(screen.queryByRole("region", { name: "Nhận xét" })).not.toBeInTheDocument();
});

test("carried results of a Primary book take a level and a test by their column", async () => {
  const arrival = {
    arrived_on: "2026-10-01",
    source_school: "Tiểu học Cũ",
    document_name: "ho-so.pdf",
    recorded_at: "2026-10-02T00:00:00Z",
  };
  const { server, handler } = primary(
    { students: [ROW(11, "An", { arrival, can_carry: true })] },
    (r) => (r.method === "PUT" ? { status: 200, body: server.detail } : undefined),
  );
  await renderApp("/gradebook/7", handler);
  fireEvent.click(await screen.findByRole("button", { name: "Nhập kết quả mang sang, An" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Mức giữa kỳ" }), {
    target: { value: "done" },
  });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Điểm giữa kỳ" }), {
    target: { value: "8" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(server.writes).toHaveLength(1));
  expect(await server.writes[0]?.json()).toEqual({
    results: [
      { kind: "mid_level", index: 1, value: null, result: "done" },
      { kind: "mid_test", index: 1, value: 8, result: null },
    ],
  });
});

test("opening a book of a subject with no Primary code says who can set it", async () => {
  await renderApp("/gradebook", (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: ME };
    if (pathname === "/api/setup/gradebooks/mine/")
      return {
        status: 200,
        body: [
          {
            subject: 2,
            subject_name: "Tiếng Việt",
            school_class: 5,
            class_name: "4A",
            terms: [{ term: 1, term_name: "HK I", gradebook: null, status: null, returned: false }],
          },
        ],
      };
    if (pathname === "/api/setup/gradebooks/")
      return { status: 400, body: { gradebook: ["no_primary_code"] } };
  });
  fireEvent.click(await screen.findByRole("button", { name: "Mở sổ HK I, Tiếng Việt lớp 4A" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Môn học chưa được gắn với môn tiểu học nên chưa mở được sổ. Nhờ quản trị trường chọn trong Môn học.",
  );
});

test("leaving writes a typed comment again, after another tab of the book erased it", async () => {
  const app = await renderApp("/gradebook/7", primary().handler);
  fireEvent.change(await comment("An"), { target: { value: "Nháp" } });
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(1));
  localStorage.clear(); // the other tab
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "Các sổ điểm" }));
  await waitFor(() => expect(app.history.location.pathname).toBe("/gradebook"));
  expect(countDrafts(ME.account.id)).toBe(1);
});
