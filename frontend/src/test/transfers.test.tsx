import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChildTransferConsent } from "@/api/portal";
import type { TransferConsent } from "@/api/report-cards";
import { goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";
import { member } from "./report-card-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const AN = { id: 11, name: "Nguyễn An", class_name: "7A", left: false };
const BINH = { id: 12, name: "Nguyễn Bình", class_name: "9B", left: false };
/** May consent for these children only. */
const GUARDIAN = (students: number[]) => ({
  ...ME,
  capabilities: [
    {
      action: "transfer_consent.give",
      scopes: [{ kind: "linked", access: "write", once_released: false, students }],
    },
  ],
});

/** The names of the files the page saves from here on. */
function savedFiles() {
  const saved: string[] = [];
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  return saved;
}

type Post = { path: string; body: unknown };
const read = async (r: Request): Promise<Post> => {
  const text = await r.clone().text();
  return { path: new URL(r.url).pathname, body: text ? JSON.parse(text) : undefined };
};

describe("the family's block", () => {
  const CONSENT = (over: Partial<ChildTransferConsent> = {}): ChildTransferConsent => ({
    id: 5,
    to_school: "THCS Hoà Bình",
    given_as: "guardian",
    given_at: "2027-06-01T03:00:00Z",
    withdrawn_at: null,
    in_force: true,
    ...over,
  });

  async function openBlock(
    consents: ChildTransferConsent[] | number,
    answer: (post: Post) => Reply = () => ({ status: 500 }),
    students = [11],
  ) {
    const posts: Post[] = [];
    await renderApp("/guardian", async (r) => {
      const { pathname } = new URL(r.url);
      if (pathname === "/api/auth/me/") return { status: 200, body: GUARDIAN(students) };
      if (pathname === "/api/portal/children/") return { status: 200, body: [AN, BINH] };
      if (r.method === "POST") {
        const post = await read(r);
        posts.push(post);
        return answer(post);
      }
      if (/children\/\d+\/transfer-consents\/$/.test(pathname))
        return typeof consents === "number"
          ? { status: consents }
          : { status: 200, body: consents };
    });
    const block = await screen.findByRole("region", { name: "Chuyển học bạ" });
    return { block, posts };
  }
  const school = (block: HTMLElement) => within(block).getByLabelText("Tên trường mới");
  const agree = (block: HTMLElement) => within(block).getByRole("button", { name: "Đồng ý" });
  const box = (block: HTMLElement) => within(block).getByRole("checkbox");
  function fill(block: HTMLElement, name: string) {
    fireEvent.change(school(block), { target: { value: name } });
    fireEvent.click(box(block));
  }

  test("before agreeing the family reads what is sent, to whom and how to take it back", async () => {
    const { block, posts } = await openBlock([]);
    expect(await within(block).findByText("Chưa có đồng ý nào.")).toBeInTheDocument();
    expect(block).toHaveTextContent(/PDF và một tệp XML/);
    expect(block).toHaveTextContent(/kể cả học bạ phát hành sau ngày bạn đồng ý/);
    expect(block).toHaveTextContent("phụ huynh, hoặc học sinh từ đủ 18 tuổi, đồng ý");
    expect(block).toHaveTextContent(
      "họ tên, ngày sinh, giới tính, mã học sinh, số định danh, điểm, nhận xét, số buổi nghỉ",
    );
    expect(block).toHaveTextContent("kể cả đồng ý do người khác cho");
    // Only the package for that School stops: the School keeps the card and its files.
    expect(block).toHaveTextContent("không tạo hay tải được gói học bạ cho trường đó nữa");
    expect(block).toHaveTextContent(/nhà trường tự giao/i);
    expect(block).toHaveTextContent(/Rút lại/);
    expect(block).toHaveTextContent(/không lấy lại được tệp đã giao/);
    expect(agree(block)).toBeDisabled();
    fireEvent.change(school(block), { target: { value: " THCS Hoà Bình " } });
    expect(agree(block)).toBeDisabled();
    // What is agreed to names the School.
    expect(box(block)).toHaveAccessibleName(/Nguyễn An.*THCS Hoà Bình/);
    fireEvent.click(box(block));
    expect(agree(block)).toBeEnabled();
    expect(posts).toEqual([]);
  });

  test("another School needs its own agreement", async () => {
    const { block } = await openBlock([]);
    fill(block, "THCS Hoà Bình");
    fireEvent.change(school(block), { target: { value: "THCS Khác" } });
    expect(box(block)).not.toBeChecked();
    expect(agree(block)).toBeDisabled();
  });

  test("agreeing sends the School's name and lists the consent", async () => {
    const consents: ChildTransferConsent[] = [];
    const { block, posts } = await openBlock(consents, () => {
      consents.push(CONSENT());
      return { status: 201, body: CONSENT() };
    });
    fill(block, " THCS Hoà Bình ");
    fireEvent.click(agree(block));
    const item = await within(block).findByRole("listitem", { name: "THCS Hoà Bình" });
    expect(posts).toEqual([
      {
        path: "/api/portal/children/11/transfer-consents/",
        body: { to_school: "THCS Hoà Bình" },
      },
    ]);
    expect(item).toHaveTextContent("Đang có hiệu lực");
    expect(item).toHaveTextContent("01/06/2027");
    expect(school(block)).toHaveValue("");
    expect(box(block)).not.toBeChecked();
    expect(within(block).getByRole("status")).toHaveTextContent("Đã ghi nhận");
  });

  test("a School already agreed to is said under its field", async () => {
    const { block } = await openBlock([CONSENT()], () => ({
      status: 400,
      body: { constraint: ["transferconsent_one_in_force"] },
    }));
    await within(block).findByRole("listitem");
    fill(block, "THCS Hoà Bình");
    fireEvent.click(agree(block));
    await waitFor(() => expect(school(block)).toHaveAccessibleDescription(/Đã có đồng ý/));
    // It may be another parent's that no longer counts.
    expect(school(block)).toHaveAccessibleDescription(/không còn hiệu lực, bấm “Rút lại”/);
    await waitFor(() => expect(school(block)).toHaveFocus());
  });

  test("a failed agreement is said at once and its form held until the list is read", async () => {
    const consents: ChildTransferConsent[] = [];
    const { block, posts } = await openBlock(consents);
    await within(block).findByText("Chưa có đồng ý nào.");
    fill(block, "THCS Hoà Bình");
    const release = stallReads();
    fireEvent.click(agree(block));
    expect(await within(block).findByRole("alert")).toHaveTextContent(/Không kết nối được/);
    expect(agree(block)).toBeDisabled();
    expect(school(block)).toHaveAttribute("readonly");
    expect(box(block)).toBeDisabled();
    // The answer was lost, not the consent.
    consents.push(CONSENT());
    release();
    expect(await within(block).findByRole("listitem")).toHaveTextContent("Đang có hiệu lực");
    await waitFor(() => expect(agree(block)).toBeEnabled());
    expect(posts).toHaveLength(1);
  });

  test("offline, a failed agreement does not hold the form", async () => {
    const { block } = await openBlock([]);
    await within(block).findByText("Chưa có đồng ý nào.");
    fill(block, "THCS Hoà Bình");
    goOffline();
    fireEvent.click(agree(block));
    await within(block).findByRole("alert");
    await waitFor(() => expect(agree(block)).toBeEnabled());
  });

  test("a consent is taken back, and what that does not do is said", async () => {
    const consents = [CONSENT()];
    const { block, posts } = await openBlock(consents, () => {
      const gone = CONSENT({ withdrawn_at: "2027-06-03T03:00:00Z", in_force: false });
      consents[0] = gone;
      return { status: 200, body: gone };
    });
    const item = await within(block).findByRole("listitem");
    const withdraw = within(item).getByRole("button", { name: "Rút lại: THCS Hoà Bình" });
    fireEvent.click(withdraw);
    fireEvent.click(withdraw); // a double press is one request
    await waitFor(() => expect(item).toHaveTextContent("Đã rút lại ngày 03/06/2027"));
    expect(posts.map((p) => p.path)).toEqual([
      "/api/portal/children/11/transfer-consents/5/withdraw/",
    ]);
    expect(within(item).queryByRole("button")).not.toBeInTheDocument();
    expect(item).toHaveFocus(); // the button pressed is gone
  });

  test("a failed withdrawal leaves the consent as it stands and says so", async () => {
    const { block, posts } = await openBlock([CONSENT()]);
    const item = await within(block).findByRole("listitem");
    const release = stallReads();
    fireEvent.click(within(item).getByRole("button"));
    expect(await within(item).findByRole("alert")).toHaveTextContent(/Không kết nối được/);
    const withdraw = within(item).getByRole("button");
    // Not `disabled`, which drops the keyboard focus; a press sends nothing.
    expect(withdraw).toBeEnabled();
    expect(withdraw).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(withdraw);
    expect(item).toHaveTextContent("Đang có hiệu lực");
    release();
    await waitFor(() => expect(withdraw).not.toHaveAttribute("aria-disabled"));
    expect(posts).toHaveLength(1);
  });

  test("a consent just given and taken back is no longer said to be recorded", async () => {
    const { block } = await openBlock([], ({ path }) =>
      path.endsWith("/withdraw/")
        ? {
            status: 200,
            body: CONSENT({ withdrawn_at: "2027-06-03T03:00:00Z", in_force: false }),
          }
        : { status: 201, body: CONSENT() },
    );
    await within(block).findByText("Chưa có đồng ý nào.");
    // Neither list is read again: the answers themselves are shown.
    const release = stallReads();
    fill(block, "THCS Hoà Bình");
    fireEvent.click(agree(block));
    const item = await within(block).findByRole("listitem");
    expect(within(block).getByRole("status")).toHaveTextContent("Đã ghi nhận");
    fireEvent.click(within(item).getByRole("button", { name: /^Rút lại/ }));
    await waitFor(() => expect(item).toHaveTextContent("Đã rút lại ngày 03/06/2027"));
    expect(within(block).getByRole("status")).toBeEmptyDOMElement();
    release();
  });

  test("a consent is typed and agreed to for one child, not the next", async () => {
    const { block } = await openBlock([], undefined, [11, 12]);
    fill(block, "THCS Hoà Bình");
    fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
    await screen.findByRole("heading", { level: 1, name: "Nguyễn Bình" });
    const next = await screen.findByRole("region", { name: "Chuyển học bạ" });
    expect(school(next)).toHaveValue("");
    expect(box(next)).toHaveAccessibleName(/Nguyễn Bình/);
    expect(box(next)).not.toBeChecked();
  });

  test("a consent that no longer counts is not shown as in force, and can be withdrawn", async () => {
    const { block } = await openBlock([CONSENT({ in_force: false })]);
    const item = await within(block).findByRole("listitem");
    expect(item).toHaveTextContent("Hiện không có hiệu lực");
    expect(item).toHaveTextContent("bấm “Rút lại” rồi đồng ý lại");
    expect(item).not.toHaveTextContent("Đang có hiệu lực");
    expect(within(item).getByRole("button", { name: /^Rút lại/ })).toBeEnabled();
  });

  test("a list that did not load says so, and is not empty", async () => {
    const { block } = await openBlock(500);
    expect(await within(block).findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
      /Không tải được/,
    );
    expect(within(block).queryByText("Chưa có đồng ý nào.")).not.toBeInTheDocument();
  }, 10_000);

  test("who may not consent for a child is not offered it", async () => {
    await openBlock([]);
    fireEvent.click(screen.getByRole("radio", { name: "Nguyễn Bình" }));
    await screen.findByRole("heading", { level: 1, name: "Nguyễn Bình" });
    expect(screen.queryByRole("region", { name: "Chuyển học bạ" })).not.toBeInTheDocument();
  });
});

describe("the principal board's requests", () => {
  const BOARD = member("transfer_package.issue");
  type TransferCard = TransferConsent["cards"][number];
  const CARD = (over: Partial<TransferCard> = {}): TransferCard => ({
    id: 21,
    school_year: "2026-2027",
    class_name: "7A",
    has_files: true,
    package: null,
    ...over,
  });
  const REQUEST = (over: Partial<TransferConsent> = {}): TransferConsent => ({
    id: 5,
    student: 11,
    student_name: "Nguyễn An",
    to_school: "THCS Hoà Bình",
    given_as: "guardian",
    given_by_name: "Nguyễn Văn Ba",
    given_at: "2027-06-01T03:00:00Z",
    cards: [CARD()],
    ...over,
  });

  async function open(
    path: string,
    requests: TransferConsent[] | number,
    {
      me = BOARD as unknown,
      answer = (() => ({ status: 500 })) as (post: Post) => Reply,
      file = (() => ({ status: 404 })) as () => Reply | Promise<Reply>,
    } = {},
  ) {
    const posts: Post[] = [];
    const { calls } = await renderApp(path, async (r) => {
      const { pathname } = new URL(r.url);
      if (pathname === "/api/auth/me/") return { status: 200, body: me };
      if (pathname === "/api/setup/timetable/mine/") return { status: 200, body: [] };
      if (r.method === "POST") {
        const post = await read(r);
        posts.push(post);
        return answer(post);
      }
      if (pathname === "/api/setup/transfer-consents/")
        return typeof requests === "number"
          ? { status: requests }
          : { status: 200, body: requests };
      if (pathname === "/api/setup/transfer-packages/8/file/") return file();
    });
    return { posts, calls };
  }
  const request = () => screen.findByRole("region", { name: "Nguyễn An" });

  test("the home inbox pins the requests, and opens their page", async () => {
    await open("/", [REQUEST(), REQUEST({ id: 6, cards: [CARD({ id: 22, package: 8 })] })]);
    const inbox = await screen.findByRole("complementary", { name: "Cần cô xử lý" });
    const ticket = (await within(inbox).findByText("Yêu cầu chuyển học bạ")).closest("article");
    expect(ticket).toHaveTextContent("2 yêu cầu");
    expect(ticket).toHaveTextContent("1 học bạ chưa có gói");
    expect(within(ticket as HTMLElement).getByRole("link")).toHaveAttribute("href", "/transfers");
  });

  test("without a request there is no ticket", async () => {
    await open("/", []);
    await screen.findByRole("complementary", { name: "Cần cô xử lý" });
    expect(screen.queryByText("Yêu cầu chuyển học bạ")).not.toBeInTheDocument();
  });

  test("without any issued card the ticket does not speak of packages", async () => {
    await open("/", [REQUEST({ cards: [] })]);
    const ticket = (await screen.findByText("Yêu cầu chuyển học bạ")).closest("article");
    expect(ticket).toHaveTextContent("Chưa có học bạ nào được phát hành");
    expect(ticket).not.toHaveTextContent("gói");
  });

  test("a teacher's home does not ask for the requests", async () => {
    const { calls } = await open("/", [REQUEST()], { me: member("leave_request.approve") });
    await screen.findByRole("complementary", { name: "Cần cô xử lý" });
    expect(calls.some((r) => r.url.includes("transfer-consents"))).toBe(false);
  });

  test("a request names the student, the School, who agreed and when", async () => {
    await open("/transfers", [REQUEST()]);
    const found = await request();
    expect(found).toHaveTextContent("THCS Hoà Bình");
    expect(found).toHaveTextContent("Nguyễn Văn Ba (phụ huynh) đồng ý ngày 01/06/2027");
    expect(found).toHaveTextContent("Năm học 2026-2027 · Lớp 7A");
  });

  test("a student's own agreement is not a Guardian's", async () => {
    await open("/transfers", [REQUEST({ given_as: "self", given_by_name: "Nguyễn An" })]);
    expect(await request()).toHaveTextContent("Học sinh tự đồng ý ngày 01/06/2027");
  });

  test("a package is made, then downloaded", async () => {
    const requests = [REQUEST()];
    const { posts } = await open("/transfers", requests, {
      answer: () => {
        requests[0] = REQUEST({ cards: [CARD({ package: 8 })] });
        return { status: 201, body: { id: 8, card: 21, consent: 5, issued_at: "" } };
      },
    });
    const found = await request();
    expect(within(found).queryByRole("button", { name: /^Tải gói/ })).not.toBeInTheDocument();
    const make = within(found).getByRole("button", {
      name: "Tạo gói học bạ năm học 2026-2027, lớp 7A, của Nguyễn An, gửi THCS Hoà Bình",
    });
    fireEvent.click(make);
    fireEvent.click(make); // a double press is one request
    const download = await within(found).findByRole("button", {
      name: "Tải gói học bạ năm học 2026-2027, lớp 7A, của Nguyễn An, gửi THCS Hoà Bình",
    });
    expect(posts).toEqual([
      { path: "/api/setup/transfer-packages/", body: { card: 21, consent: 5 } },
    ]);
    expect(within(found).queryByRole("button", { name: /^Tạo gói/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(found).getByRole("listitem")).toHaveFocus());
    // Its consent was withdrawn a moment ago.
    fireEvent.click(download);
    expect(await within(found).findByRole("alert")).toHaveTextContent(/Không còn tải được gói/);
  });

  test("two students of one name have packages that cannot be mixed up", async () => {
    const saved = savedFiles();
    const long = `Trường "Dân lập" A/B ${"rất dài ".repeat(20)}`;
    const { calls } = await open(
      "/transfers",
      [
        REQUEST({ cards: [CARD({ package: 8 })] }),
        REQUEST({ id: 6, student: 12, to_school: long, cards: [CARD({ id: 22, package: 8 })] }),
      ],
      { file: () => ({ status: 200, body: "PK" }) },
    );
    const [first, second] = await screen.findAllByRole("button", { name: /^Tải gói/ });
    expect(first).toHaveAccessibleName(/THCS Hoà Bình$/);
    expect(second).toHaveAccessibleName(/Dân lập/);
    fireEvent.click(first as HTMLElement);
    await waitFor(() =>
      expect(saved).toEqual(["report-card-Nguyễn An-7A-2026-2027-THCS Hoà Bình-21.zip"]),
    );
    expect(calls.map((r) => new URL(r.url).pathname)).toContain(
      "/api/setup/transfer-packages/8/file/",
    );
    fireEvent.click(second as HTMLElement);
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]).toMatch(
      /^report-card-Nguyễn An-7A-2026-2027-Trường -Dân lập- A-B [^/"]{1,25}-22\.zip$/,
    );
  });

  test("a package that arrives after signing out is not saved", async () => {
    const saved = savedFiles();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { calls } = await open("/transfers", [REQUEST({ cards: [CARD({ package: 8 })] })], {
      answer: () => ({ status: 204 }),
      file: async () => {
        await held;
        return { status: 200, body: "PK" };
      },
    });
    const download = await screen.findByRole("button", { name: /^Tải gói/ });
    fireEvent.click(download);
    await waitFor(() => expect(calls.some((r) => r.url.endsWith("/file/"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
    await waitFor(() => expect(download).not.toBeInTheDocument());
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(saved).toEqual([]);
  });

  test("a card without files says what to do, and offers no package", async () => {
    await open("/transfers", [REQUEST({ cards: [CARD({ has_files: false })] })]);
    const found = await request();
    expect(found).toHaveTextContent(/Chưa đủ tệp/);
    expect(within(found).queryByRole("button")).not.toBeInTheDocument();
  });

  test("a consent withdrawn meanwhile is said, though its request is gone", async () => {
    const requests = [REQUEST()];
    await open("/transfers", requests, {
      answer: () => {
        requests.length = 0;
        return { status: 400, body: { consent: ["not_in_force"] } };
      },
    });
    fireEvent.click(within(await request()).getByRole("button", { name: /^Tạo gói/ }));
    await screen.findByText("Chưa có yêu cầu chuyển học bạ nào.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Nguyễn An, THCS Hoà Bình.*không còn hiệu lực/,
    );
  });

  test("a card revoked meanwhile is said, though its row is gone", async () => {
    const requests = [REQUEST()];
    await open("/transfers", requests, {
      answer: () => {
        requests[0] = REQUEST({ cards: [] });
        return { status: 400, body: { card: ["not_issued"] } };
      },
    });
    fireEvent.click(within(await request()).getByRole("button", { name: /^Tạo gói/ }));
    await screen.findByText("Học sinh chưa có học bạ nào được phát hành.");
    expect(screen.getByRole("alert")).toHaveTextContent(/Nguyễn An.*đã thu hồi/);
  });

  test("a failed package is said at once and held until the requests are read", async () => {
    const { posts } = await open("/transfers", [REQUEST()]);
    const found = await request();
    const release = stallReads();
    fireEvent.click(within(found).getByRole("button", { name: /^Tạo gói/ }));
    // Beside the button pressed: the top of the page may be out of sight.
    expect(await within(found).findByRole("alert")).toHaveTextContent(/Không kết nối được/);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const make = within(found).getByRole("button", { name: /^Tạo gói/ });
    expect(make).toBeEnabled();
    expect(make).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(make);
    release();
    await waitFor(() => expect(make).not.toHaveAttribute("aria-disabled"));
    expect(posts).toHaveLength(1);
  });

  test("a list that did not load says so", async () => {
    await open("/transfers", 500);
    expect(await screen.findByRole("alert", {}, { timeout: 9000 })).toHaveTextContent(
      /Không tải được/,
    );
    expect(screen.queryByText("Chưa có yêu cầu chuyển học bạ nào.")).not.toBeInTheDocument();
  }, 10_000);

  test("who may not make packages is told so and asks for nothing", async () => {
    const { calls } = await open("/transfers", [REQUEST()], { me: ME });
    expect(await screen.findByText(/Bạn không có quyền/)).toBeInTheDocument();
    expect(calls.some((r) => r.url.includes("transfer-consents"))).toBe(false);
  });
});
