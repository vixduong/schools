import type { Editor } from "@tiptap/core";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import "@/components/content/content-editor"; // loaded here, not inside the first test's wait
import { clearDrafts, countDrafts, countQuestionDrafts, unsavedText } from "@/lib/drafts";
import { ME, type Reply, renderApp } from "./render-app";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const said = (text: string) => ({
  v: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const QUESTION = {
  id: 12,
  number: 1,
  subject: 5,
  subject_name: "Hóa học",
  grade_number: 8,
  author: 3,
  author_name: "Cô Lan",
  kind: "single_choice",
  chapter: "Axit",
  difficulty: "know",
  content: {
    type: "doc",
    v: 1,
    content: [
      ...said("Chất nào là axit?").content,
      { type: "mathBlock", attrs: { latex: "\\ce{H2SO4}" } },
    ],
  },
  options: ["Muối", "Giấm", "Đường", "Nước"].map((name, i) => ({
    id: "opt" + i,
    content: said(name),
  })),
  archived: false,
  made_at: "2026-12-20T02:00:00Z",
};
const FULL = {
  ...QUESTION,
  answer: { option: "opt1" } as Record<string, unknown>,
  solution: said("Vì có vị chua") as unknown,
  latest: 1,
  can: { edit: true, copy: true },
};

const TEACHER = {
  ...ME,
  role_assignments: [{ role: "subject_teacher" }],
  capabilities: [
    { action: "question.author", scopes: [{ kind: "s", access: "write", subjects: [5, 6] }] },
    { action: "question.view", scopes: [{ kind: "s", access: "read", subjects: [5, 6] }] },
  ],
};
const PAIRS = [
  { subject: 5, subject_name: "Hóa học", school_class: 1, class_name: "8A", terms: [] },
  { subject: 5, subject_name: "Hóa học", school_class: 2, class_name: "8B", terms: [] },
  { subject: 6, subject_name: "Vật lí", school_class: 1, class_name: "8A", terms: [] },
  { subject: 9, subject_name: "Đạo đức", school_class: 4, class_name: "1A", terms: [] },
];

type Posted = { path: string; body: Record<string, unknown> };

/** The bank's API with one question; \`reply\` answers a write, else it is saved as version 2. */
function bank({
  me = TEACHER as unknown,
  question = FULL as Record<string, unknown> | null,
  pages = [[QUESTION]] as unknown[][],
  posts = [] as Posted[],
  reply = (() => undefined) as (posted: Posted) => Reply | undefined,
} = {}) {
  let current = question;
  return {
    posts,
    become: (next: Record<string, unknown>) => {
      current = next;
    },
    handler: async (r: Request): Promise<Reply | undefined> => {
      const { pathname, searchParams } = new URL(r.url);
      if (pathname === "/api/auth/me/") return { status: 200, body: me };
      if (pathname === "/api/setup/gradebooks/mine/") return { status: 200, body: PAIRS };
      if (pathname === "/api/online-tests/subjects/")
        return {
          status: 200,
          body: [
            { id: 5, name: "Hóa học", can_author: true },
            { id: 6, name: "Vật lí", can_author: true },
            { id: 7, name: "Sinh học", can_author: false },
          ],
        };
      if (pathname === "/api/online-tests/chapters/")
        return { status: 200, body: { chapters: ["Axit", "Bazơ"] } };
      if (r.method === "POST" && pathname.startsWith("/api/online-tests/")) {
        const sent = await r.clone().text();
        const posted = { path: pathname, body: sent ? JSON.parse(sent) : {} };
        posts.push(posted);
        const answer = reply(posted);
        if (answer) return answer;
        if (pathname.endsWith("/archive/")) current = { ...current, archived: true };
        else if (pathname.endsWith("/restore/")) current = { ...current, archived: false };
        else current = { ...current, ...posted.body, number: 2, latest: 2 };
        return { status: 201, body: current };
      }
      if (pathname === "/api/online-tests/questions/") {
        const page = Number(searchParams.get("cursor") ?? 0);
        const next = pages[page + 1] && "http://a.localhost" + pathname + "?cursor=" + (page + 1);
        return { status: 200, body: { next: next ?? null, previous: null, results: pages[page] } };
      }
      if (/^\/api\/online-tests\/questions\/\d+\/$/.test(pathname))
        return current ? { status: 200, body: current } : { status: 404 };
    },
  };
}

const editorOf = async (name: string) =>
  ((await screen.findByRole("textbox", { name })) as HTMLElement & { editor: Editor }).editor;
async function type(name: string, text: string) {
  const editor = await editorOf(name);
  act(() => void editor.commands.setContent("<p>" + text + "</p>", { emitUpdate: true }));
}
const pick = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

test("the bank is in the menu of who may see it, and closed to others", async () => {
  await renderApp("/questions", bank().handler);
  expect(await screen.findByRole("link", { name: "Ngân hàng câu hỏi" })).toBeInTheDocument();
  expect(await screen.findByText("Chất nào là axit?")).toBeInTheDocument();
});

test("a member with no bank sees neither the menu entry nor the list", async () => {
  const { calls } = await renderApp("/questions", bank({ me: ME }).handler);
  expect(await screen.findByText("Bạn không có quyền xem ngân hàng câu hỏi.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Ngân hàng câu hỏi" })).not.toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/online-tests/"))).toBe(false);
});

test("the list shows the question rendered, its options and what it is", async () => {
  await renderApp("/questions", bank().handler);
  const item = (await screen.findByText("Chất nào là axit?")).closest("li") as HTMLElement;
  expect(item.querySelector(".katex-display")).toBeInTheDocument();
  expect(item).toHaveTextContent("Hóa học · khối 8 · Axit · Biết · Chọn một phương án");
  const difficulty = screen.getByLabelText("Mức độ");
  expect(
    within(difficulty)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Tất cả", "Biết", "Hiểu", "Vận dụng"]);
  expect(within(item).getByText("Giấm")).toBeInTheDocument();
  expect(item).toHaveTextContent("Cô Lan");
  expect(
    within(item).getByRole("link", { name: /^Mở câu hỏi: Chất nào là axit\?/ }),
  ).toHaveAttribute("href", "/questions/12");
});

test("a filter goes into the address and into what is asked; an odd address is no filter", async () => {
  const { calls, history } = await renderApp(
    "/questions?kind=nothing&grade=99&difficulty=apply",
    bank().handler,
  );
  const asked = () =>
    calls
      .map((r) => new URL(r.url))
      .filter((u) => u.pathname === "/api/online-tests/questions/")
      .map((u) => u.search);
  await screen.findByText("Chất nào là axit?");
  expect(asked()).toContain("?difficulty=apply");
  expect(screen.getByLabelText("Mức độ")).toHaveValue("apply");
  await screen.findByRole("option", { name: "Vật lí" });
  expect(screen.queryByRole("option", { name: "Đạo đức" })).not.toBeInTheDocument();
  await pick("Môn", "6");
  await waitFor(() => expect(asked()).toContain("?subject=6&difficulty=apply"));
  await screen.findByRole("option", { name: "Bazơ" });
  await pick("Chương", "Bazơ");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Của tôi" }));
  await waitFor(() => expect(history.location.href).toContain("mine=true"));
  expect(history.location.href).toContain("subject=6");
  await waitFor(() =>
    expect(asked().at(-1)).toBe("?subject=6&chapter=Baz%C6%A1&difficulty=apply&mine=true"),
  );
});

test("the subjects to filter by are the server's, also one with no question yet", async () => {
  const { calls } = await renderApp("/questions", bank().handler);
  expect(await screen.findByRole("option", { name: "Sinh học" })).toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/gradebooks/mine/"))).toBe(false);
});

test("more questions are asked for by the page's cursor", async () => {
  const other = { ...QUESTION, id: 13, content: said("Câu cũ hơn") };
  await renderApp("/questions", bank({ pages: [[QUESTION], [other]] }).handler);
  await press("Xem thêm");
  expect(await screen.findByText("Câu cũ hơn")).toBeInTheDocument();
  expect(screen.getByText("Chất nào là axit?")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Xem thêm" })).not.toBeInTheDocument();
});

test("an empty bank is said", async () => {
  await renderApp("/questions", bank({ pages: [[]] }).handler);
  expect(await screen.findByText("Chưa có câu hỏi nào.")).toBeInTheDocument();
});

test("a bank that cannot be read is said, not shown as empty", async () => {
  const { handler } = bank();
  await renderApp("/questions", (r) =>
    new URL(r.url).pathname === "/api/online-tests/questions/" ? { status: 500 } : handler(r),
  );
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /^Không tải được câu hỏi/,
  );
  expect(screen.queryByText("Chưa có câu hỏi nào.")).not.toBeInTheDocument();
}, 12000);

test("a new question of four options is sent and opens as saved, without a leave prompt", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { handler, posts } = bank();
  const { history } = await renderApp("/questions/new", handler);
  await screen.findByRole("option", { name: "Hóa học" });
  await pick("Môn", "5");
  await pick("Khối", "8");
  await pick("Mức độ", "apply");
  await pick("Chương", "Axit");
  await type("Nội dung", "Chất nào chua?");
  for (const [i, letter] of ["A", "B", "C", "D"].entries())
    await type("Phương án " + letter, "Chất " + i);
  fireEvent.click(screen.getByRole("radio", { name: "Phương án B là đáp án đúng" }));
  await press("Lưu câu hỏi");
  await waitFor(() => expect(history.location.pathname).toBe("/questions/12"));
  expect(confirm).not.toHaveBeenCalled();
  const [post] = posts;
  const options = post?.body.options as { id: string; content: unknown }[];
  expect(post).toMatchObject({
    path: "/api/online-tests/questions/",
    body: {
      subject: 5,
      grade_number: 8,
      kind: "single_choice",
      difficulty: "apply",
      chapter: "Axit",
      content: said("Chất nào chua?"),
      solution: null,
      answer: { option: options[1]?.id },
    },
  });
  expect(options.map((o) => o.content)).toEqual([0, 1, 2, 3].map((i) => said("Chất " + i)));
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("a new question just saved takes no more typing while its page opens", async () => {
  const { handler, posts } = bank();
  const { history } = await renderApp("/questions/new", handler);
  await type("Nội dung", "Chất nào chua?");
  vi.spyOn(history, "replace").mockImplementation(() => {}); // the page to come is slow
  await press("Lưu câu hỏi");
  expect(await screen.findByText("Đã lưu")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Lưu câu hỏi" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Nội dung" }).closest("[inert]")).not.toBeNull();
  expect(posts).toHaveLength(1);
});

test("a new question whose answer is lost is not saved twice unseen", async () => {
  const { handler } = bank({ reply: () => ({ status: 502 }) });
  await renderApp("/questions/new", handler);
  await type("Nội dung", "Chất nào chua?");
  await press("Lưu câu hỏi");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Không rõ câu hỏi đã lưu chưa/);
  expect(screen.getByRole("link", { name: "Xem danh sách ở thẻ mới" })).toHaveAttribute(
    "href",
    "/questions",
  );
  expect(screen.getByRole("button", { name: "Lưu câu hỏi" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Nội dung" }).closest("[inert]")).not.toBeNull();
  await press("Chưa có, viết tiếp");
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu câu hỏi" })).toBeEnabled());
  expect((await editorOf("Nội dung")).getText()).toBe("Chất nào chua?");
});

test("true or false is chosen for each statement, and a kind keeps what the other holds", async () => {
  const { handler, posts } = bank();
  await renderApp("/questions/new", handler);
  await type("Phương án A", "Giữ lại");
  await pick("Dạng", "true_false");
  await pick("Dạng", "single_choice");
  expect((await editorOf("Phương án A")).getText()).toBe("Giữ lại");
  await pick("Dạng", "true_false");
  for (const letter of ["a", "b", "c", "d"]) await type("Ý " + letter, "Ý " + letter);
  for (const [letter, truth] of Object.entries({ a: "Đúng", b: "Sai", c: "Sai", d: "Đúng" }))
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Ý " + letter + " đúng hay sai" })).getByRole(
        "radio",
        { name: truth },
      ),
    );
  await press("Lưu câu hỏi");
  await waitFor(() => expect(posts).toHaveLength(1));
  const { options, answer } = (posts[0] as Posted).body as {
    options: { id: string }[];
    answer: { statements: Record<string, boolean> };
  };
  expect(options.map((o) => answer.statements[o.id])).toEqual([true, false, false, true]);
});

test("short answers go as rows with match_case; a written question has neither", async () => {
  const { handler, posts } = bank({ reply: () => ({ status: 500 }) });
  await renderApp("/questions/new", handler);
  await pick("Dạng", "short_answer");
  await pick("Đáp án 1", "12,5");
  await press("Thêm đáp án");
  expect(await screen.findByLabelText("Đáp án 2")).toHaveFocus();
  await pick("Đáp án 2", "12.5");
  await press("Thêm đáp án");
  fireEvent.click(screen.getByRole("checkbox", { name: "Phân biệt chữ hoa và chữ thường" }));
  await press("Lưu câu hỏi");
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]?.body).toMatchObject({
    options: [],
    answer: { accepted: ["12,5", "12.5"], match_case: true },
  });
  await press("Chưa có, viết tiếp");
  await pick("Dạng", "written");
  await press("Lưu câu hỏi");
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]?.body).toMatchObject({ options: [], answer: {} });
});

test("an option just added has the caret", async () => {
  // As main.tsx renders: the editor is taken out and put back once, which drops the caret.
  configure({ reactStrictMode: true });
  try {
    await renderApp("/questions/new", bank().handler);
    await press("Thêm phương án");
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Phương án E" })).toHaveFocus());
  } finally {
    configure({ reactStrictMode: false });
  }
});

test("a refused save is worded under its field, unfolds the solution and keeps what was typed", async () => {
  const { handler } = bank({
    reply: () => ({
      status: 400,
      body: { options: { "2": { content: ["required"] } }, solution: ["latex_command"] },
    }),
  });
  await renderApp("/questions/12", handler);
  await type("Nội dung", "Sửa lại");
  await press("Lưu câu hỏi");
  const option = await screen.findByRole("textbox", { name: "Phương án C" });
  await waitFor(() => expect(option).toHaveFocus());
  expect(option).toHaveAttribute("aria-invalid", "true");
  expect(option).toHaveAccessibleDescription("Cần nhập nội dung.");
  const solution = screen.getByRole("textbox", { name: "Lời giải" });
  expect(solution).toHaveAccessibleDescription(/^Công thức dùng lệnh không được phép/);
  expect(solution.closest("details")).toHaveAttribute("open");
  expect((await editorOf("Nội dung")).getText()).toBe("Sửa lại");
});

test("no right option chosen is said by its rows", async () => {
  const { handler } = bank({
    reply: () => ({ status: 400, body: { answer: ["does_not_fit"] } }),
  });
  await renderApp("/questions/new", handler);
  await press("Lưu câu hỏi");
  expect(await screen.findByText("Chọn phương án đúng.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("group", { name: "Các phương án" })).toHaveFocus());
});

test("a saved question reads as unchanged, is saved over its number, and says so", async () => {
  const { handler, posts } = bank();
  await renderApp("/questions/12", handler);
  const save = await screen.findByRole("button", { name: "Lưu câu hỏi" });
  expect(save).toBeDisabled();
  await type("Nội dung", "Bản hai");
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    path: "/api/online-tests/questions/12/versions/",
    body: { expected: 1, content: said("Bản hai"), solution: said("Vì có vị chua") },
  });
  expect(posts[0]?.body).not.toHaveProperty("subject");
  expect(await screen.findByText("Đã lưu")).toBeInTheDocument();
  expect(save).toBeDisabled();
  expect(countDrafts(ME.account.id)).toBe(0);
});

test("what is typed stays on the device, leaving asks, and the draft is offered again", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { handler } = bank();
  const { history } = await renderApp("/questions/new", handler);
  await type("Nội dung", "Chưa xong");
  await waitFor(() => expect(countQuestionDrafts(ME.account.id)).toBe(1));
  fireEvent.click(screen.getByRole("link", { name: "Thông báo" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(confirm.mock.calls[0]?.[0]).toMatch(/^Câu hỏi chưa lưu\./);
  expect(history.location.pathname).toBe("/questions/new");

  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "Thông báo" }));
  await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
  history.push("/questions/new");
  await press("Khôi phục");
  expect((await editorOf("Nội dung")).getText()).toBe("Chưa xong");
});

const draftKeys = () => Object.keys(localStorage).filter((key) => key.includes(":question-"));

test.each([
  ["leaving the page", "leave"],
  ["closing the tab", "close"],
])("%s writes the draft again, after another tab erased it", async (_, way) => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { history } = await renderApp("/questions/new", bank().handler);
  await type("Nội dung", "Chưa xong");
  await waitFor(() => expect(countQuestionDrafts(ME.account.id)).toBe(1));
  localStorage.clear(); // the other tab
  if (way === "close") fireEvent(window, new Event("beforeunload", { cancelable: true }));
  else {
    history.push("/notices");
    await waitFor(() => expect(history.location.pathname).toBe("/notices"));
  }
  expect(countQuestionDrafts(ME.account.id)).toBe(1);
});

test("a tab closed after a sign-out elsewhere writes no draft back", async () => {
  await renderApp("/questions/new", bank().handler);
  await type("Nội dung", "Chưa xong");
  await waitFor(() => expect(countQuestionDrafts(ME.account.id)).toBe(1));
  clearDrafts(ME.account.id); // the sign-out, in another tab
  fireEvent(window, new Event("beforeunload", { cancelable: true }));
  expect(countQuestionDrafts(ME.account.id)).toBe(0);
});

test("a sign-out marked later than now, by a clock since put right, does not stop the draft", async () => {
  localStorage.setItem("drafts-cleared:" + location.host, String(Date.now() + 86_400_000));
  await renderApp("/questions/new", bank().handler);
  await type("Nội dung", "Chưa xong");
  await waitFor(() => expect(countQuestionDrafts(ME.account.id)).toBe(1));
  for (const key of draftKeys()) localStorage.removeItem(key); // another tab
  fireEvent(window, new Event("beforeunload", { cancelable: true }));
  expect(countQuestionDrafts(ME.account.id)).toBe(1);
});

test("a sign-out elsewhere counts also after the device's clock went back", async () => {
  await renderApp("/questions/new", bank().handler);
  await type("Nội dung", "Chưa xong");
  await waitFor(() => expect(countQuestionDrafts(ME.account.id)).toBe(1));
  const earlier = Date.now() - 3_600_000;
  vi.spyOn(Date, "now").mockReturnValue(earlier);
  clearDrafts(ME.account.id);
  fireEvent(window, new Event("beforeunload", { cancelable: true }));
  expect(countQuestionDrafts(ME.account.id)).toBe(0);
});

test("a sign-out goes through where the storage is off", async () => {
  const { handler } = bank();
  const { history } = await renderApp("/questions", (r) =>
    new URL(r.url).pathname === "/api/auth/logout/" ? { status: 204 } : handler(r),
  );
  await screen.findByText("Chất nào là axit?");
  const storage = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("off", "SecurityError");
  });
  onTestFinished(() => storage.mockRestore());
  await press("Đăng xuất");
  await waitFor(() => expect(history.location.pathname).toBe("/login"));
});

test("a sign-out goes through when this browser cannot store anything", async () => {
  const { handler } = bank();
  const { history } = await renderApp("/questions", (r) =>
    new URL(r.url).pathname === "/api/auth/logout/" ? { status: 204 } : handler(r),
  );
  await screen.findByText("Chất nào là axit?");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await press("Đăng xuất");
  await waitFor(() => expect(history.location.pathname).toBe("/login"));
});

test("a new question can be written where this browser keeps nothing", async () => {
  for (const call of ["getItem", "setItem", "removeItem", "key"] as const)
    vi.spyOn(Storage.prototype, call).mockImplementation(() => {
      throw new DOMException("off", "SecurityError");
    });
  vi.spyOn(Storage.prototype, "length", "get").mockImplementation(() => {
    throw new DOMException("off", "SecurityError");
  });
  await renderApp("/questions/new", bank().handler);
  expect(await editorOf("Nội dung")).toBeDefined();
});

test("each new question is kept under a draft id of its own", async () => {
  const written = async () => {
    await renderApp("/questions/new", bank().handler);
    await type("Nội dung", "Chưa xong");
    await waitFor(() => expect(draftKeys()).toHaveLength(1));
    const [key] = draftKeys();
    cleanup();
    localStorage.clear();
    return key;
  };
  expect(await written()).not.toBe(await written());
});

test("a new question left unsaved moves to the next one's draft id, and can be dropped", async () => {
  configure({ reactStrictMode: true }); // the id is taken up once, however often React asks
  try {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await renderApp("/questions/new", bank().handler);
    await type("Nội dung", "Của tab kia");
    await waitFor(() => expect(draftKeys()).toHaveLength(1));
    const [first] = draftKeys();
    cleanup();
    await renderApp("/questions/new", bank().handler);
    await screen.findByRole("button", { name: "Khôi phục" });
    expect(draftKeys()).toHaveLength(1);
    expect(draftKeys()[0]).not.toBe(first);
    await press("Bỏ");
    await waitFor(() => expect(draftKeys()).toHaveLength(0));
  } finally {
    configure({ reactStrictMode: false });
  }
});

test("removing an option keeps the right answer with its own option", async () => {
  const { handler, posts } = bank();
  await renderApp("/questions/12", handler);
  await press("Bỏ phương án A");
  await press("Lưu câu hỏi");
  await waitFor(() => expect(posts).toHaveLength(1));
  const { options, answer } = (posts[0] as Posted).body as {
    options: { id: string; content: unknown }[];
    answer: { option: string };
  };
  expect(options.find((o) => o.id === answer.option)?.content).toEqual(said("Giấm"));
  expect(options.map((o) => o.content)).toEqual(["Giấm", "Đường", "Nước"].map(said));
});

test("typed work stays, and says why, when the right to edit is taken away meanwhile", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const api = bank();
  const { queryClient, history } = await renderApp("/questions/12", api.handler);
  await type("Nội dung", "Của tôi");
  api.become({ ...FULL, can: { edit: false, copy: true } });
  await act(() => queryClient.invalidateQueries());
  expect(await screen.findByText(/^Bạn không còn quyền sửa câu hỏi này/)).toHaveAttribute(
    "role",
    "alert",
  );
  expect((await editorOf("Nội dung")).getText()).toBe("Của tôi");
  expect(screen.getByRole("button", { name: "Lưu câu hỏi" })).toBeDisabled();
  history.push("/notices");
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(confirm.mock.calls[0]?.[0]).toMatch(/không còn quyền sửa/);
});

test("with nothing typed, a right taken away leaves the question to read", async () => {
  const api = bank();
  const { queryClient } = await renderApp("/questions/12", api.handler);
  await screen.findByRole("button", { name: "Lưu câu hỏi" });
  api.become({ ...FULL, can: { edit: false, copy: true } });
  await act(() => queryClient.invalidateQueries());
  expect(await screen.findByText("Đáp án đúng")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

const unknown = { v: 1, type: "doc", content: [{ type: "audio", attrs: { id: 4 } }] };

test.each([
  ["the content", { content: unknown }],
  ["an option", { options: [{ id: "opt0", content: unknown }, ...FULL.options.slice(1)] }],
  ["the solution", { solution: unknown }],
])("a question with a node this page does not know in %s is not saved", async (_, part) => {
  const { handler, posts } = bank({ question: { ...FULL, ...part } });
  await renderApp("/questions/12", handler);
  await pick("Mức độ", "apply");
  expect(await screen.findByText(/^Câu hỏi này có phần trang chưa đọc được/)).toBeInTheDocument();
  const save = screen.getByRole("button", { name: "Lưu câu hỏi" });
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest("form") as HTMLFormElement);
  await act(() => new Promise((done) => setTimeout(done, 20)));
  expect(posts).toHaveLength(0);
});

test("a kept draft is offered before anything is typed over it", async () => {
  const typed = JSON.stringify({
    subject: "5",
    grade: "8",
    kind: "written",
    chapter: "",
    difficulty: "know",
    content: said("Từ hôm qua"),
    options: [],
    right: "",
    statements: [],
    accepted: [""],
    matchCase: false,
    solution: { v: 1, type: "doc", content: [{ type: "paragraph" }] },
  });
  const key = "gradebook-draft:" + location.host + ":1:question-new";
  localStorage.setItem(
    key,
    JSON.stringify({ at: Date.now(), edits: { question: { text: typed, expected: null } } }),
  );
  await renderApp("/questions/new", bank().handler);
  await press("Khôi phục");
  expect((await editorOf("Nội dung")).getText()).toBe("Từ hôm qua");
  expect(await screen.findByLabelText("Khối")).toHaveValue("8");
  expect(countQuestionDrafts(ME.account.id)).toBe(1);
});

test("saved elsewhere meanwhile: what was typed stays, and goes over the newer one when told", async () => {
  const api = bank({
    reply: ({ body }) =>
      body.expected === 1 ? { status: 400, body: { expected: ["changed_meanwhile"] } } : undefined,
  });
  await renderApp("/questions/12", api.handler);
  await type("Nội dung", "Của tôi");
  api.become({ ...FULL, number: 2, latest: 2, content: said("Từ máy khác") });
  await press("Lưu câu hỏi");
  await screen.findByRole("button", { name: "Giữ của tôi, câu hỏi" });
  expect(screen.getByRole("alert")).toHaveTextContent(/^Câu hỏi này vừa được lưu ở nơi khác/);
  expect((await editorOf("Nội dung")).getText()).toBe("Của tôi");
  await press("Giữ của tôi, câu hỏi");
  await press("Lưu câu hỏi");
  await waitFor(() => expect(api.posts).toHaveLength(2));
  expect(api.posts[1]?.body).toMatchObject({ expected: 2, content: said("Của tôi") });
});

test("the newer version can be taken instead", async () => {
  const api = bank({
    reply: () => ({ status: 400, body: { expected: ["changed_meanwhile"] } }),
  });
  await renderApp("/questions/12", api.handler);
  await type("Nội dung", "Của tôi");
  api.become({ ...FULL, number: 2, latest: 2, content: said("Từ máy khác") });
  await press("Lưu câu hỏi");
  await press("Lấy bản mới, câu hỏi");
  await waitFor(async () => expect((await editorOf("Nội dung")).getText()).toBe("Từ máy khác"));
  await waitFor(() => expect(countDrafts(ME.account.id)).toBe(0));
});

test("a colleague reads the question with its answer and copies it into a subject of theirs", async () => {
  const colleague = { ...FULL, can: { edit: false, copy: true } };
  const { handler, posts } = bank({
    question: colleague,
    reply: () => ({ status: 201, body: { ...colleague, id: 13 } }),
  });
  const { history } = await renderApp("/questions/12", handler);
  const right = (await screen.findByText("Giấm")).closest("li");
  expect(right).toHaveTextContent("Đáp án đúng");
  expect(screen.getByText("Muối").closest("li")).not.toHaveTextContent("Đáp án đúng");
  expect(screen.getByText("Vì có vị chua")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu câu hỏi" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cất đi" })).not.toBeInTheDocument();
  await press("Sao chép");
  await waitFor(() => expect(screen.getByLabelText("Chép vào môn")).toHaveValue("5"));
  await pick("Chép vào môn", "6");
  await pick("Khối của bản chép", "9");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Sao chép" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({
    path: "/api/online-tests/questions/12/copy/",
    body: { subject: 6, grade_number: 9 },
  });
  await waitFor(() => expect(history.location.pathname).toBe("/questions/13"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the author puts a question away and takes it back, only once the server says so", async () => {
  let down = true;
  const { handler } = bank({ reply: () => (down ? { status: 500 } : undefined) });
  await renderApp("/questions/12", handler);
  await press("Cất đi");
  expect(await screen.findByText(/^Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cất đi" })).toBeInTheDocument();
  down = false;
  await press("Cất đi");
  expect(await screen.findByText(/^Câu hỏi đã cất/)).toBeInTheDocument();
  await press("Lấy lại");
  expect(await screen.findByRole("button", { name: "Cất đi" })).toBeInTheDocument();
});

test("a question that is not there says so", async () => {
  await renderApp("/questions/99", bank({ question: null }).handler);
  expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
    /^Không mở được câu hỏi/,
  );
}, 12000);

test("the sign-out question names unsaved questions apart from cells", () => {
  expect(unsavedText(2, 0, 0, 1)).toBe("2 ô và 1 câu hỏi");
});
