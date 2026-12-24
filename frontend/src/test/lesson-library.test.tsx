import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@/components/content/content-editor"; // loaded here, not inside the first test's wait
import { ME, type Reply, renderApp } from "./render-app";

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-01T18:30:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const ITEM = {
  id: 7,
  title: "Phân số",
  chapter: "Số hữu tỉ",
  subject: 5,
  subject_name: "Toán",
  grade_number: 7,
  author: 3,
  author_name: "Cô Hoa",
  shared_at: "2027-02-20T18:00:00Z", // 21/02 at the School
};
const COPY = {
  ...ITEM,
  id: 9,
  number: 1,
  latest: 1,
  author: 4,
  author_name: "Cô Lan",
  archived: false,
  shared_version: null,
  copies: 0,
  made_at: "2027-03-01T18:30:00Z",
  content: said("Phân số là gì?"),
  can: { edit: true, withdraw: true },
};
const scope = (action: string, access: string) => ({ action, scopes: [{ kind: "s", access }] });
const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [scope("question.author", "write"), scope("question.view", "read")],
};
const BOARD = { ...TEACHER, capabilities: [scope("question.view", "read")] };
const OWN = [
  { id: 5, name: "Toán", can_author: true },
  { id: 6, name: "Vật lí", can_author: true },
  { id: 8, name: "Hoá học", can_author: false },
];

/** The API with one shared lesson; `reply` answers the copying, else it is done. */
function api({
  me = TEACHER as unknown,
  pages = [[ITEM]] as unknown[][],
  subjects = OWN,
  reply = (() => undefined) as (nth: number) => Reply | Promise<Reply> | undefined,
} = {}) {
  let shared = true;
  const sent: { path: string; body: unknown }[] = [];
  return {
    sent,
    end: () => {
      shared = false;
    },
    handler: async (r: Request): Promise<Reply | undefined> => {
      const { pathname, searchParams } = new URL(r.url);
      const list = (all: unknown[][]) => {
        const page = Number(searchParams.get("cursor") ?? 0);
        const next = all[page + 1] && "http://a.localhost" + pathname + "?cursor=" + (page + 1);
        return { status: 200, body: { next: next ?? null, previous: null, results: all[page] } };
      };
      if (pathname === "/api/auth/me/") return { status: 200, body: me };
      if (pathname === "/api/online-tests/subjects/") return { status: 200, body: subjects };
      if (pathname === "/api/lessons/library/chapters/")
        return { status: 200, body: { chapters: ["Số hữu tỉ", "Số thực"] } };
      if (pathname === "/api/lessons/library/") return list(pages);
      if (pathname === "/api/lessons/") return list([[{ ...COPY, content: undefined }]]);
      if (pathname === "/api/lessons/library/7/")
        return shared
          ? { status: 200, body: { ...ITEM, content: said("Phân số là gì?") } }
          : { status: 404 };
      if (pathname === "/api/lessons/library/8/")
        return {
          status: 200,
          body: { ...ITEM, id: 8, title: "Số nguyên", content: said("Số nguyên là gì?") },
        };
      if (pathname === "/api/lessons/9/") return { status: 200, body: COPY };
      if (pathname === "/api/lessons/9/publications/") return { status: 200, body: [] };
      if (pathname.endsWith("/copy/")) {
        sent.push({ path: pathname, body: await r.clone().json() });
        return reply(sent.length) ?? { status: 201, body: COPY };
      }
    },
  };
}

const open = async (options: Parameters<typeof api>[0] = {}) => {
  const server = api(options);
  const app = await renderApp("/lessons/library/7", server.handler);
  await screen.findByText("Phân số là gì?");
  return { ...server, ...app };
};
const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const ask = async () => {
  await waitFor(() => expect(button("Chép về của tôi")).toBeEnabled());
  await press("Chép về của tôi");
  return screen.getByRole("dialog");
};
const enter = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const asked = (calls: Request[], path: string) =>
  calls
    .map((r) => new URL(r.url))
    .filter((u) => u.pathname === path)
    .map((u) => u.search);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const wait = { timeout: 9000 };

// --- the list -------------------------------------------------------------------------------------

test("the group's lessons are a tab of their own, each with its author and day", async () => {
  const older = { ...ITEM, id: 8, title: "Số nguyên", chapter: "" };
  const { history, calls } = await renderApp("/lessons", api({ pages: [[ITEM], [older]] }).handler);
  const tab = await screen.findByRole("tab", { name: "Của tổ" });
  expect(screen.getByRole("tab", { name: "Bài soạn" })).toHaveAttribute("aria-selected", "true");
  expect(asked(calls, "/api/lessons/library/")).toEqual([]);
  fireEvent.mouseDown(tab);
  await waitFor(() => expect(history.location.href).toContain("tab=library"));
  const link = await screen.findByRole("link", { name: "Phân số" });
  expect(link).toHaveAttribute("href", "/lessons/library/7");
  expect(link.closest("li")).toHaveTextContent(
    "Toán · khối 7 · Số hữu tỉ · Cô Hoa · chia sẻ 21/02",
  );
  await press("Xem thêm");
  expect(await screen.findByRole("link", { name: "Số nguyên" })).toBeInTheDocument();
});

test("the library is filtered by subject, Grade, chapter and words, in the address", async () => {
  const { calls, history } = await renderApp(
    "/lessons?tab=library&subject=5&archived=true",
    api().handler,
  );
  const last = () => asked(calls, "/api/lessons/library/").at(-1);
  await screen.findByRole("link", { name: "Phân số" });
  expect(last()).toBe("?subject=5"); // the library has no archive
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  await screen.findByRole("option", { name: "Số thực" });
  expect(asked(calls, "/api/lessons/library/chapters/")).toEqual(["?subject=5"]);
  await enter("Chương", "Số thực");
  await waitFor(() => expect(last()).toBe("?subject=5&chapter=S%E1%BB%91%20th%E1%BB%B1c"));
  await enter("Tìm trong tên và nội dung", " phan so ");
  await press("Tìm");
  await waitFor(() => expect(last()).toContain("q=phan%20so"));
  await enter("Khối", "7"); // whose chapters are others
  await waitFor(() => expect(last()).toBe("?subject=5&grade=7&q=phan%20so"));
  expect(history.location.href).toContain("tab=library");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Bài soạn" }));
  await waitFor(() =>
    expect(asked(calls, "/api/lessons/").at(-1)).toBe("?subject=5&grade=7&q=phan%20so"),
  );
});

test("an empty library, none that match and one that cannot be read are told apart", async () => {
  const { history } = await renderApp("/lessons?tab=library", api({ pages: [[]] }).handler);
  expect(await screen.findByText("Tổ chưa có bài giảng nào được chia sẻ.")).toBeInTheDocument();
  act(() => history.push("/lessons?tab=library&grade=7"));
  expect(await screen.findByText(/^Không có bài giảng nào khớp/)).toBeInTheDocument();
});

test("a library that cannot be read says so", async () => {
  const { handler } = api();
  await renderApp("/lessons?tab=library", (r) =>
    new URL(r.url).pathname === "/api/lessons/library/" ? { status: 500 } : handler(r),
  );
  expect(await screen.findByText(/^Không tải được bài giảng/, {}, wait)).toBeInTheDocument();
  expect(screen.queryByText(/chưa có bài giảng/)).not.toBeInTheDocument();
}, 12000);

// --- reading one ----------------------------------------------------------------------------------

test("a shared lesson opens to read, and nothing is asked or said of its other versions", async () => {
  const { calls } = await open();
  expect(screen.getByRole("heading", { name: "Phân số", level: 1 })).toBeInTheDocument();
  expect(screen.getByText("Toán · khối 7 · Số hữu tỉ · Cô Hoa · chia sẻ 21/02")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Bài giảng của tổ" })).toHaveAttribute(
    "href",
    "/lessons?tab=library",
  );
  expect(screen.getByRole("main")).not.toHaveTextContent(/bản \d|bản mới|bản nháp|đang soạn/i);
  const paths = calls.map((r) => new URL(r.url).pathname);
  expect(paths.filter((path) => path.startsWith("/api/lessons/"))).toEqual([
    "/api/lessons/library/7/",
  ]);
});

test("one that is no longer shared says so", async () => {
  const { end, handler } = api();
  end();
  await renderApp("/lessons/library/7", handler);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Bài giảng này không có, hoặc không còn được chia sẻ với bạn.",
  );
  expect(screen.queryByRole("button", { name: "Chép về của tôi" })).not.toBeInTheDocument();
});

test("the board reads and copies nothing", async () => {
  await open({ me: BOARD });
  expect(screen.queryByRole("button", { name: "Chép về của tôi" })).not.toBeInTheDocument();
});

// --- copying --------------------------------------------------------------------------------------

test("a copy goes where the copier says and opens as their own lesson, not the original", async () => {
  const { sent, history } = await open();
  const dialog = await ask();
  expect(dialog).toHaveTextContent("Sửa bài chép không đổi bài gốc của Cô Hoa.");
  const subject = screen.getByLabelText("Chép vào môn");
  expect(subject).toHaveValue("5");
  expect(within(subject).queryByRole("option", { name: "Hoá học" })).not.toBeInTheDocument();
  await enter("Chép vào môn", "6");
  await enter("Khối của bài chép", "8");
  await press("Chép bài");
  await waitFor(() => expect(history.location.pathname).toBe("/lessons/9"));
  expect(sent).toEqual([{ path: "/api/lessons/7/copy/", body: { subject: 6, grade_number: 8 } }]);
  expect(
    await screen.findByText("Đây là bài chép của bạn. Sửa ở đây không đổi bài gốc của Cô Hoa."),
  ).toBeInTheDocument();
  expect(screen.getByText(/· bài của bạn$/)).toBeInTheDocument();
  expect(await screen.findByRole("textbox", { name: "Nội dung" })).toHaveTextContent(
    "Phân số là gì?",
  );
});

test("a teacher of another subject of the group copies into theirs", async () => {
  const { sent } = await open({
    subjects: OWN.map((s) => ({ ...s, can_author: s.id === 6 })),
  });
  await ask();
  expect(screen.getByLabelText("Chép vào môn")).toHaveValue("6");
  await press("Chép bài");
  await waitFor(() => expect(sent[0]?.body).toEqual({ subject: 6, grade_number: 7 }));
});

test("a lost answer: closed and opened again, nothing is copied twice unseen", async () => {
  const { sent, history } = await open({
    reply: (nth) => (nth === 1 ? { status: 502 } : undefined),
  });
  await ask();
  await press("Chép bài");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không rõ bài chép đã lưu chưa/);
  expect(screen.getByRole("link", { name: "Xem danh sách ở thẻ mới" })).toHaveAttribute(
    "href",
    "/lessons",
  );
  expect(button("Chép bài")).toBeDisabled();
  await press("Huỷ");
  await waitFor(() => expect(button("Chép về của tôi")).toHaveFocus());
  await ask();
  expect(screen.getByRole("alert")).toHaveTextContent(/^Không rõ bài chép đã lưu chưa/);
  fireEvent.submit(screen.getByRole("dialog").querySelector("form") as HTMLFormElement);
  await settle();
  expect(sent).toHaveLength(1);
  await press("Chưa có, chép lại");
  await waitFor(() => expect(history.location.pathname).toBe("/lessons/9"));
  expect(sent).toHaveLength(2);
});

test("copied again after a lost answer, it goes where it was sent the first time", async () => {
  const { sent } = await open({ reply: (nth) => (nth === 1 ? { status: 502 } : undefined) });
  await ask();
  await enter("Chép vào môn", "6");
  await enter("Khối của bài chép", "8");
  await press("Chép bài");
  await screen.findByText(/^Không rõ bài chép/);
  await press("Huỷ");
  await ask();
  expect(screen.getByLabelText("Chép vào môn")).toHaveValue("6");
  expect(screen.getByLabelText("Khối của bài chép")).toHaveValue("8");
  await press("Chưa có, chép lại");
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent.map((s) => s.body)).toEqual(Array(2).fill({ subject: 6, grade_number: 8 }));
});

test("a lost answer is remembered when the page is left and opened again", async () => {
  const { sent, history } = await open({ reply: () => ({ status: 502 }) });
  await ask();
  await press("Chép bài");
  await screen.findByText(/^Không rõ bài chép/);
  act(() => history.push("/lessons?tab=library"));
  fireEvent.click(await screen.findByRole("link", { name: "Phân số" }));
  await screen.findByText("Phân số là gì?");
  await ask();
  expect(screen.getByRole("alert")).toHaveTextContent(/^Không rõ bài chép đã lưu chưa/);
  expect(button("Chép bài")).toBeDisabled();
  expect(sent).toHaveLength(1);
});

test("a refusal is not said again on a later visit", async () => {
  const { history } = await open({ reply: () => ({ status: 400, body: { subject: ["x"] } }) });
  await ask();
  await press("Chép bài");
  await screen.findByText(/^Không chép vào môn này được/);
  act(() => history.push("/lessons?tab=library"));
  fireEvent.click(await screen.findByRole("link", { name: "Phân số" }));
  await screen.findByText("Phân số là gì?");
  await ask();
  expect(screen.queryByText(/^Không chép vào môn này được/)).not.toBeInTheDocument();
});

test("a copy under way when the page is left is not started again, and holds no other lesson", async () => {
  const answers: ((reply: Reply) => void)[] = [];
  const { sent, history, end, queryClient } = await open({
    reply: () => new Promise((resolve) => answers.push(resolve)),
  });
  await ask();
  await press("Chép bài");
  await waitFor(() => expect(sent).toHaveLength(1));
  act(() => history.push("/lessons/library/8"));
  await screen.findByText("Số nguyên là gì?");
  await ask();
  await press("Chép bài");
  await waitFor(() => expect(sent[1]?.path).toBe("/api/lessons/8/copy/"));
  act(() => history.push("/lessons/library/7"));
  await screen.findByText("Phân số là gì?");
  expect(await screen.findByText("Đang chép…")).toBeInTheDocument();
  expect(button("Chép về của tôi")).toBeDisabled();
  await act(async () => answers[0]?.({ status: 201, body: COPY }));
  expect(await screen.findByText("Bạn đã chép bài này.")).toBeInTheDocument();
  expect(screen.queryByText("Đang chép…")).not.toBeInTheDocument();
  expect(history.location.pathname).toBe("/lessons/library/7");
  end(); // the copy is still theirs to find
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(screen.queryByText("Phân số là gì?")).not.toBeInTheDocument());
  const link = screen.getByRole("link", { name: "Mở bài chép" });
  expect(link).toHaveAttribute("href", "/lessons/9");
});

test("an old refusal is not said again when the dialog is opened again", async () => {
  await open({ reply: () => ({ status: 400, body: { subject: ["does_not_exist"] } }) });
  await ask();
  await enter("Chép vào môn", "6");
  await press("Chép bài");
  await screen.findByText(/^Không chép vào môn này được/);
  await press("Huỷ");
  await ask();
  expect(screen.getByLabelText("Chép vào môn")).toHaveValue("5"); // which nobody refused
  expect(screen.queryByText(/^Không chép vào môn này được/)).not.toBeInTheDocument();
});

test("closed after the sharing ended, the keyboard goes to what says so", async () => {
  const { end } = await open({ reply: () => ({ status: 404 }) });
  await ask();
  end();
  await press("Chép bài");
  await waitFor(() => expect(screen.queryByText("Phân số là gì?")).not.toBeInTheDocument());
  await press("Huỷ");
  const gone = await screen.findByText(/không còn được chia sẻ với bạn/);
  await waitFor(() => expect(gone).toHaveFocus());
});

test("pressed twice at once, it is copied once", async () => {
  const { sent } = await open({ reply: () => new Promise<Reply>(() => {}) });
  const form = (await ask()).querySelector("form") as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form); // before the page is drawn again
  await settle();
  expect(sent).toHaveLength(1);
});

test("a copy under way cannot be closed, also when the sharing ends meanwhile", async () => {
  let answer!: (reply: Reply) => void;
  const { end, queryClient, history, sent } = await open({
    reply: () => new Promise((resolve) => (answer = resolve)),
  });
  await ask();
  await press("Chép bài");
  await waitFor(() => expect(button("Huỷ")).toBeDisabled());
  end();
  await act(() => queryClient.invalidateQueries());
  await waitFor(() => expect(screen.queryByText("Phân số là gì?")).not.toBeInTheDocument());
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await act(async () => answer({ status: 201, body: COPY }));
  await waitFor(() => expect(history.location.pathname).toBe("/lessons/9"));
  expect(sent).toHaveLength(1);
});

test.each([
  [404, undefined],
  [400, { constraint: ["lesson_copied_from_shared"] }],
])("a sharing that ended is said, and is no lost answer (%i)", async (status, body) => {
  await open({ reply: () => ({ status, body }) });
  await ask();
  await press("Chép bài");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Chưa chép được: tác giả không còn chia sẻ bài này.",
  );
  expect(screen.queryByText(/^Không rõ/)).not.toBeInTheDocument();
});

test("a subject that is refused is said under it", async () => {
  await open({ reply: () => ({ status: 400, body: { subject: ["does_not_exist"] } }) });
  await ask();
  await press("Chép bài");
  expect(await screen.findByText("Không chép vào môn này được. Chọn môn khác.")).toBeVisible();
  expect(screen.getByLabelText("Chép vào môn")).toHaveAttribute("aria-invalid", "true");
});
