import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TODAY } from "./class-day-fixtures";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const link = (id: number, student: number, over = {}) => ({
  id,
  membership: 31,
  student,
  relation: "mother",
  may_collect: true,
  valid_from: "2000-01-01",
  valid_to: null as string | null,
  ...over,
});

function guardiansApi(access?: "read" | "write") {
  const setup = {
    links: [
      link(1, 11),
      link(2, 11, { membership: 32, relation: "father", may_collect: false }),
      link(3, 11, { membership: 33, relation: "grandparent", valid_to: "2001-01-01" }),
    ],
    answer: undefined as ((body: { may_collect: boolean }) => Reply) | undefined,
    writes: [] as unknown[],
  };
  const lists: Record<string, unknown> = {
    "school-years": [{ id: 1, name: "2026-2027", starts_on: "2000-01-01", ends_on: "2099-12-31" }],
    grades: [
      { id: 3, level: 1, number: 104 },
      { id: 4, level: 2, number: 7 },
    ],
    classes: [
      { id: 21, school_year: 1, grade: 3, name: "Mầm" },
      { id: 22, school_year: 1, grade: 3, name: "Chồi" },
      { id: 23, school_year: 1, grade: 4, name: "7A" },
      { id: 24, school_year: 2, grade: 3, name: "Mầm năm cũ" },
    ],
    students: [
      { id: 11, full_name: "Nguyễn Bông" },
      { id: 12, full_name: "Trần Cún" },
      { id: 13, full_name: "Lê Dâu" },
    ],
    memberships: [
      { id: 31, display_name: "Chị Hoa" },
      { id: 32, display_name: "Anh Ba" },
      { id: 33, display_name: "Bà Tư" },
    ],
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname, searchParams } = new URL(r.url);
    if (pathname === "/api/auth/me/")
      return {
        status: 200,
        body: {
          ...ME,
          capabilities: access
            ? [{ action: "school.configure", scopes: [{ kind: "school", access }] }]
            : [],
        },
      };
    if (r.method === "PATCH") {
      const body = await r.json();
      setup.writes.push([pathname, body]);
      if (setup.answer) return setup.answer(body);
      setup.links = setup.links.map((one) =>
        pathname.endsWith(`/${one.id}/`) ? { ...one, ...body } : one,
      );
      return { status: 200, body: {} };
    }
    const name = pathname.replace("/api/setup/", "").replace("/", "");
    if (name === "guardian-links") return { status: 200, body: setup.links };
    if (name === "enrollments") {
      expect(searchParams.get("on")).toBe(TODAY);
      const pupils = searchParams.get("school_class") === "21" ? [11, 12] : [13];
      return { status: 200, body: pupils.map((student) => ({ id: student, student })) };
    }
    if (name in lists) return { status: 200, body: lists[name] };
  };
  return { setup, handler };
}

const PAGE = "/setup/guardians";
const childOf = (name: string) => screen.findByRole("region", { name });
async function openMam(handler: Parameters<typeof renderApp>[1]) {
  await renderApp(PAGE, handler);
  expect(await childOf("Lê Dâu")).toBeInTheDocument(); // of "Chồi", the first by name
  fireEvent.change(screen.getByLabelText("Lớp"), { target: { value: "21" } });
  return childOf("Nguyễn Bông");
}
const UNBAR = "Bỏ chặn Anh Ba đón Nguyễn Bông ở trang này";
/** Once the links were read again. */
async function pressReady(button: HTMLElement) {
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

test("each child of a Preschool class has its Guardians, with who may not collect in words", async () => {
  const { handler } = guardiansApi("write");
  const bong = await openMam(handler);
  const [mother, father, ...others] = within(bong).getAllByRole("listitem");
  expect(mother).toHaveTextContent("Chị HoaMẹKhông bị chặn ở trang này");
  expect(father).toHaveTextContent("Anh BaBốKhông được đón");
  expect(document.body).not.toHaveTextContent("Được đón"); // the board may bar them elsewhere
  expect(screen.getByText(/Hỏi ban giám hiệu trước khi trả lời phụ huynh\.$/)).toHaveTextContent(
    "Trang này chỉ ghi phụ huynh bị chặn ở đây. Ban giám hiệu có thể chặn thêm người trong mục Đón trẻ của lớp; trang này không cho biết điều đó.",
  );
  expect(others).toHaveLength(0); // a link that has ended is no Guardian of today
  expect(await childOf("Trần Cún")).toHaveTextContent("Chưa có phụ huynh nào.");
  const pick = screen.getByLabelText("Lớp");
  expect(
    within(pick)
      .getAllByRole("option")
      .map((one) => one.textContent),
  ).toEqual(["Chồi", "Mầm"]);
});

test("the School admin says that a Guardian may not collect the child, and what that does", async () => {
  const { setup, handler } = guardiansApi("write");
  const bong = await openMam(handler);
  fireEvent.click(within(bong).getByRole("button", { name: "Không cho Chị Hoa đón Nguyễn Bông" }));
  const dialog = await screen.findByRole("dialog", { name: "Không cho Chị Hoa đón Nguyễn Bông" });
  expect(dialog).toHaveTextContent("Hệ thống từ chối ghi là Chị Hoa đã đón Nguyễn Bông");
  const send = within(dialog).getByRole("button", { name: "Không cho đón" });
  expect(send).toHaveAccessibleDescription("Chị Hoa (Mẹ) · Nguyễn Bông, lớp Mầm");
  await pressReady(send);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(setup.writes).toEqual([["/api/setup/guardian-links/1/", { may_collect: false }]]);
  expect(screen.getByRole("status")).toHaveTextContent("Chị Hoa không được đón Nguyễn Bông nữa.");
  await waitFor(() =>
    expect(within(bong).getAllByRole("listitem")[0]).toHaveTextContent("Không được đón"),
  );
});

test("a Guardian is unbarred on this page, which is not leave to collect", async () => {
  const { setup, handler } = guardiansApi("write");
  const bong = await openMam(handler);
  fireEvent.click(within(bong).getByRole("button", { name: UNBAR }));
  const dialog = await screen.findByRole("dialog", { name: UNBAR });
  expect(dialog).toHaveTextContent(
    "Chỉ bỏ chặn ở trang này. Nếu ban giám hiệu còn chặn Anh Ba trong mục Đón trẻ của lớp thì Anh Ba vẫn không đón được.",
  );
  const send = within(dialog).getByRole("button", { name: "Bỏ chặn" });
  expect(send).toHaveAccessibleDescription("Anh Ba (Bố) · Nguyễn Bông, lớp Mầm");
  await pressReady(send);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(setup.writes).toEqual([["/api/setup/guardian-links/2/", { may_collect: true }]]);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Đã bỏ chặn Anh Ba ở trang này. Nếu ban giám hiệu còn chặn thì Anh Ba vẫn không đón được Nguyễn Bông.",
  );
});

test("the question waits for the links read after the press", async () => {
  const { setup, handler } = guardiansApi("write");
  const bong = await openMam(handler);
  const release = stallReads();
  fireEvent.click(within(bong).getByRole("button", { name: UNBAR }));
  const send = within(await screen.findByRole("dialog")).getByRole("button", { name: "Bỏ chặn" });
  expect(send).toBeDisabled();
  release();
  await pressReady(send);
  await waitFor(() => expect(setup.writes).toHaveLength(1));
});

test("a link that has ended since is not asked about", async () => {
  const { setup, handler } = guardiansApi("write");
  const bong = await openMam(handler);
  setup.links = setup.links.map((one) => (one.id === 2 ? { ...one, valid_to: "2001-01-01" } : one));
  fireEvent.click(within(bong).getByRole("button", { name: UNBAR }));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent(
      "Anh Ba không còn là phụ huynh của Nguyễn Bông ở trường nên không đổi được ở trang này.",
    ),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(bong).not.toHaveTextContent("Anh Ba");
  expect(setup.writes).toHaveLength(0);
});

test("a change whose answer was lost is found in the links, not sent twice", async () => {
  const { setup, handler } = guardiansApi("write");
  const bong = await openMam(handler);
  setup.answer = () => {
    setup.links = setup.links.map((one) => (one.id === 1 ? { ...one, may_collect: false } : one));
    return { status: 502 };
  };
  fireEvent.click(within(bong).getByRole("button", { name: "Không cho Chị Hoa đón Nguyễn Bông" }));
  const dialog = await screen.findByRole("dialog");
  await pressReady(within(dialog).getByRole("button", { name: "Không cho đón" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("Chị Hoa không được đón Nguyễn Bông nữa.");
  expect(setup.writes).toHaveLength(1);
});

test("without a connection the page and the question say so, and nothing can be sent", async () => {
  const { handler } = guardiansApi("write");
  const bong = await openMam(handler);
  goOffline();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không có mạng.");
  fireEvent.click(within(bong).getByRole("button", { name: UNBAR }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Không có mạng nên chưa đổi được.");
  expect(within(dialog).getByRole("button", { name: "Bỏ chặn" })).toBeDisabled();
});

test("a change that was refused is not shown as made", async () => {
  const { setup, handler } = guardiansApi("write");
  setup.answer = () => ({ status: 403, body: {} });
  const bong = await openMam(handler);
  fireEvent.click(within(bong).getByRole("button", { name: "Không cho Chị Hoa đón Nguyễn Bông" }));
  const dialog = await screen.findByRole("dialog");
  await pressReady(within(dialog).getByRole("button", { name: "Không cho đón" }));
  expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  expect(bong).toHaveTextContent("Chị HoaMẹKhông bị chặn ở trang này"); // behind the question
});

test("the board reads who may collect without a way to change it", async () => {
  const { handler } = guardiansApi("read");
  expect(await openMam(handler)).toHaveTextContent("Không được đón");
  expect(screen.queryByRole("button", { name: /đón Nguyễn Bông/ })).not.toBeInTheDocument();
});

test("lists that are on their way are said to be", async () => {
  const { handler } = guardiansApi("read");
  await renderApp(PAGE, handler);
  await childOf("Lê Dâu");
  const release = stallReads();
  fireEvent.change(screen.getByLabelText("Lớp"), { target: { value: "21" } });
  expect(screen.queryByRole("region", { name: "Lê Dâu" })).not.toBeInTheDocument();
  expect(screen.getByText("Đang tải…")).toBeInTheDocument();
  release();
  await childOf("Nguyễn Bông");
  expect(screen.queryByText("Đang tải…")).not.toBeInTheDocument();
});

test("a class that cannot be read is said, never shown as empty or on its way", async () => {
  const { handler } = guardiansApi("read");
  const { queryClient } = await renderApp(PAGE, (r) =>
    r.url.includes("school_class=21") ? { status: 500, body: {} } : handler(r),
  );
  await childOf("Lê Dâu");
  queryClient.setDefaultOptions({ queries: { retry: false } });
  fireEvent.change(screen.getByLabelText("Lớp"), { target: { value: "21" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Không tải được dữ liệu.");
  expect(screen.queryByText(/Đang tải|chưa có trẻ/)).not.toBeInTheDocument();
});

test("a member without the right reads nothing", async () => {
  const { handler } = guardiansApi();
  const { calls } = await renderApp(PAGE, handler);
  expect(await screen.findByText("Bạn không có quyền xem phụ huynh của trẻ.")).toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/api/setup/"))).toBe(false);
});
