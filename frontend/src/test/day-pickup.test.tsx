import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { File as NodeFile } from "node:buffer";
import type { components } from "@/api/schema";
import { shiftDay, viDate } from "@/lib/attendance";
import { BOARD, classDayApi, kid, TEACHER, TODAY } from "./class-day-fixtures";
import { goOffline, type Reply, renderApp, stallReads } from "./render-app";

type Child = components["schemas"]["PickupChild"];
type HandOver = components["schemas"]["HandOver"];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const PAGE = `/classes/5/days/${TODAY}`;
const own = (action: string, access: string) => ({
  action,
  scopes: [{ kind: "homeroom_class", access, school_classes: [5] }],
});
const school = (action: string, access: string) => ({
  action,
  scopes: [{ kind: "school", access }],
});
const LAN = {
  ...TEACHER,
  capabilities: [
    ...TEACHER.capabilities,
    own("pickup.record", "write"),
    own("pickup.manage", "write"),
    own("pickup.bar", "read"),
  ],
};
const PRINCIPAL = {
  ...BOARD,
  capabilities: [
    ...BOARD.capabilities,
    school("pickup.record", "read"),
    school("pickup.bar", "write"),
  ],
};

const MOTHER = {
  id: 31,
  name: "Chị Hoa",
  relation: "mother",
  phone: "0912000005",
  may_collect: true,
  former: false,
  same_name_as_barred: false,
};
const BA = {
  ...MOTHER,
  id: 32,
  name: "Anh Ba",
  relation: "father",
  phone: "0912000006",
  may_collect: false,
};
const SAU = {
  id: 51,
  name: "Bà Sáu",
  relation: "Bà ngoại",
  phone: "0987654321",
  has_photo: true,
  from_on: TODAY,
  may_collect: true,
  ask_the_school: false,
  same_name_as_barred: false,
};
const TU = {
  id: 61,
  name: "Chú Tư",
  phone: "0987654322",
  given_by_name: "Chị Hoa",
  same_name_as_barred: false,
};
const BAR = {
  id: 71,
  who: "Ông Năm, theo quyết định của tòa",
  guardian: null,
  from_on: TODAY,
  has_document: true,
};
const child = (id: number, name: string, over: Partial<Child> = {}): Child => ({
  id,
  name,
  status: "present",
  hand_over: null,
  taken_back: null,
  bars: [],
  guardians: [MOTHER],
  collectors: [SAU],
  permissions: [TU],
  ...over,
});
const handed = (over: Partial<HandOver> = {}): HandOver => ({
  id: 80,
  on: TODAY,
  time: "16:05:00",
  kind: "collector",
  name: "Bà Sáu",
  by_name: "Cô Mai",
  was_handed_over: true,
  corrects: null,
  ...over,
});
const back = (over: Partial<HandOver> = {}) =>
  handed({
    id: 81,
    time: "16:10:00",
    kind: null,
    name: null,
    was_handed_over: false,
    corrects: 80,
    ...over,
  });

/** The class going home, held as the server would; a test changes `door` behind the page. */
function doorApi(children: Child[], me: unknown = LAN, on = TODAY) {
  const { handler: day } = classDayApi(
    children.map((c) => kid(c.id, c.name, null, { attendance: c.status })),
    me,
    on,
  );
  const door = {
    children,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: false,
    reads: 0,
  };
  const writes: { path: string; body: any }[] = [];
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path } = new URL(r.url);
    const own = `/api/preschool/classes/5/days/${on}/pickup/`;
    if (r.method === "GET" && path === own) {
      door.reads += 1;
      if (door.fail) return { status: 500 };
      return {
        status: 200,
        body: {
          school_class: 5,
          class_name: "Mầm",
          on,
          can_record: me === LAN && on === TODAY,
          children: door.children,
        },
      };
    }
    if (r.method === "GET" || !/pickup|collectors/.test(path)) return day(r);
    const text = await r.clone().text();
    const json = r.headers.get("content-type")?.includes("json");
    writes.push({ path, body: json ? JSON.parse(text) : text });
    if (door.answer) return door.answer();
    if (path !== own) return { status: path.endsWith("/end/") ? 204 : 201, body: undefined };
    const sent = JSON.parse(text);
    const of = door.children.find((c) => c.id === sent.student)!;
    const kind = (["guardian", "collector", "permission"] as const).find((k) => sent[k]);
    const row = handed({
      id: 90 + writes.length,
      time: "16:20:00",
      kind: kind ?? null,
      name: (kind && of[`${kind}s`].find((p) => p.id === sent[kind])?.name) ?? null,
      by_name: "Cô Lan",
      was_handed_over: sent.was_handed_over ?? true,
      corrects: sent.corrects,
    });
    door.children = door.children.map((c) =>
      c === of ? { ...c, hand_over: kind ? row : null, taken_back: kind ? null : row } : c,
    );
    return { status: 201, body: row };
  };
  return { door, writes, handler };
}

const panel = () => screen.findByRole("tabpanel", { name: "Đón trẻ" });
async function openTab() {
  const tab = await screen.findByRole("tab", { name: "Đón trẻ" });
  fireEvent.mouseDown(tab, { button: 0 });
  return panel();
}
const row = async (name: string) =>
  (await within(await panel()).findByRole("heading", { name: new RegExp(`^${name}`) })).closest(
    "li",
  ) as HTMLElement;
async function openChild(name: string) {
  const button = within(await row(name)).getByRole("button", { name: new RegExp(`^${name}`) });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  return row(name);
}
/** Opens the card and waits for the reading that it asks for. */
async function openAndRead(name: string) {
  await openChild(name);
  await waitFor(async () =>
    expect(within(await panel()).getByRole("button", { name: "Đọc lại" })).toBeEnabled(),
  );
}
async function choose(name: string, person: string, label = "Giao cho người này") {
  const opened = await openChild(name);
  fireEvent.click(
    within(opened).getByRole("button", { name: new RegExp(`^${label}, ${name}, ${person}`) }),
  );
  return screen.findByRole("dialog");
}
const confirmIn = (dialog: HTMLElement, name = "Xác nhận đã giao trẻ") =>
  within(dialog).getByRole("button", { name });
const ready = (button: HTMLElement) =>
  waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
async function press(dialog: HTMLElement, name?: string) {
  const button = confirmIn(dialog, name);
  await ready(button);
  fireEvent.click(button);
}
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
async function leave(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng" }));
  await closed();
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

// --- the class ------------------------------------------------------------------------------------

test("who is left stands on top; who has no mark is counted apart, and who is away comes last", async () => {
  const { handler } = doorApi([
    child(11, "An", { status: "absent_excused" }),
    child(12, "Bông", { hand_over: handed() }),
    child(13, "Cún"),
    child(14, "Dâu", { status: null }),
    child(15, "Gấu"),
  ]);
  await renderApp(PAGE, handler);
  const door = await openTab();
  await row("Cún");
  const names = within(door)
    .getAllByRole("heading", { level: 3 })
    .map((h) => h.textContent);
  expect(names).toEqual(["Cún", "Gấu", "Dâu", "Bông", "An"]);
  expect(door).toHaveTextContent("Còn 2 trẻ chưa được đón.");
  expect(door).toHaveTextContent("1 trẻ chưa điểm danh");
  expect(await row("Bông")).toHaveTextContent("Đã đón: Bà Sáu");
  expect(await row("Bông")).toHaveTextContent("Cô Mai ghi lúc 16:05");
  expect(await row("Cún")).toHaveTextContent("Chưa được đón");
});

test("the list is read when its tab is opened, not with the attendance", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await screen.findByRole("tab", { name: "Đón trẻ" });
  await pause();
  expect(door.reads).toBe(0);
  await openTab();
  await row("Bông");
  expect(door.reads).toBe(1);
});

test("a child opens to who may collect, with photo and phone; who may not has the reason and no button", async () => {
  const tomorrow = shiftDay(TODAY, 1);
  const { handler } = doorApi([
    child(11, "Bông", {
      guardians: [MOTHER, BA],
      collectors: [
        SAU,
        { ...SAU, id: 52, name: "Cô Bảy", from_on: tomorrow, may_collect: false, has_photo: false },
        { ...SAU, id: 53, name: "Dì Chín", may_collect: false, ask_the_school: true },
        // Barred and yet to begin.
        {
          ...SAU,
          id: 54,
          name: "Bà Mười",
          from_on: tomorrow,
          may_collect: false,
          ask_the_school: true,
        },
      ],
    }),
  ]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  const person = (name: string) => within(bong).getByText(name).closest("li") as HTMLElement;
  expect(within(person("Bà Sáu")).getByRole("img", { name: "Ảnh của Bà Sáu" })).toHaveAttribute(
    "src",
    "/api/preschool/collectors/51/photo/",
  );
  expect(person("Bà Sáu")).toHaveTextContent("0987654321");
  expect(person("Chị Hoa")).toHaveTextContent("Mẹ");
  expect(person("Chú Tư")).toHaveTextContent("Chị Hoa cho phép đón hôm nay");
  expect(person("Cô Bảy")).toHaveTextContent(`Được đón từ ${viDate(tomorrow)}`);
  for (const name of ["Anh Ba", "Dì Chín", "Bà Mười"])
    expect(person(name)).toHaveTextContent("Không được đón lúc này. Hỏi ban giám hiệu.");
  expect(person("Bà Mười")).not.toHaveTextContent("Được đón từ");
  for (const name of ["Anh Ba", "Cô Bảy", "Dì Chín", "Bà Mười"])
    expect(within(person(name)).queryByRole("button", { name: /^Giao/ })).not.toBeInTheDocument();
  expect(within(person("Cô Bảy")).getByText("Không có ảnh")).toBeInTheDocument();
});

test("a photo that does not load says so", async () => {
  const { handler } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  fireEvent.error(within(bong).getByRole("img", { name: "Ảnh của Bà Sáu" }));
  expect(within(bong).getByText("Không tải được ảnh")).toBeInTheDocument();
  fireEvent.click(within(await panel()).getByRole("button", { name: "Đọc lại" }));
  expect(await within(bong).findByRole("img", { name: "Ảnh của Bà Sáu" })).toBeInTheDocument();
});

// --- the hand-over --------------------------------------------------------------------------------

test("the child and the person read back are the ones recorded, whatever is read meanwhile", async () => {
  const { handler, writes, door } = doorApi([child(11, "Bông"), child(12, "Cún")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Cún", "Bà Sáu");
  const said = "Đã giao Cún cho Bà Sáu (Bà ngoại), số điện thoại 0987654321.";
  expect(dialog).toHaveTextContent(said);
  expect(within(dialog).getByRole("img", { name: "Ảnh của Bà Sáu" })).toBeInTheDocument();
  door.children = [child(9, "Ba"), child(12, "Cún"), child(11, "Bông")];
  await act(() => queryClient.invalidateQueries());
  expect(dialog).toHaveTextContent(said);
  await press(dialog);
  await closed();
  expect(writes).toEqual([
    {
      path: `/api/preschool/classes/5/days/${TODAY}/pickup/`,
      body: { student: 12, collector: 51, corrects: null },
    },
  ]);
  expect(await row("Cún")).toHaveTextContent("Đã đón: Bà Sáu");
  expect(await row("Bông")).toHaveTextContent("Chưa được đón");
  expect(within(await panel()).getByRole("status")).toHaveTextContent("Đã ghi: Bà Sáu đón Cún.");
  // Back up, where that is said and the next child stands.
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Đón trẻ hôm nay" })).toHaveFocus(),
  );
});

test.each([
  ["Chị Hoa", { guardian: 31 }],
  ["Chú Tư", { permission: 61 }],
])("%s is named as what they are", async (person, named) => {
  const { handler, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await press(await choose("Bông", person));
  await closed();
  expect(writes[0]!.body).toEqual({ student: 11, ...named, corrects: null });
});

test("a bar and a barred person's name stand in words above the list and beside the control", async () => {
  const { handler } = doorApi([
    child(11, "Bông", { bars: [BAR], collectors: [{ ...SAU, same_name_as_barred: true }] }),
  ]);
  await renderApp(PAGE, handler);
  await openTab();
  expect(await row("Bông")).toHaveTextContent("Có người không được đón");
  const bong = await openChild("Bông");
  const words = "Không được đón: Ông Năm, theo quyết định của tòa";
  const barred = within(bong).getByText(words);
  const people = within(bong).getByRole("list", { name: "Người đón Bông" });
  expect(barred.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(bong).getByRole("link", { name: /^Xem giấy tờ/ })).toHaveAttribute(
    "href",
    "/api/preschool/pickup-bars/71/document/",
  );
  const dialog = await choose("Bông", "Bà Sáu");
  const button = confirmIn(dialog);
  expect(button).toHaveAccessibleDescription(expect.stringContaining(words));
  expect(button).toHaveAccessibleDescription(
    expect.stringContaining("Bà Sáu trùng tên với người không được đón"),
  );
  expect(within(dialog).getByText(words)).toBeVisible();
});

test("a Guardian whose link does not let them collect is warned of as a bar is", async () => {
  const { handler } = doorApi([
    child(11, "Bông", { guardians: [MOTHER, BA] }),
    child(12, "Cún", { guardians: [MOTHER, { ...BA, former: true }] }),
    // One bar, named once.
    child(13, "Dâu", { guardians: [BA], bars: [{ ...BAR, guardian: 32 }] }),
  ]);
  await renderApp(PAGE, handler);
  await openTab();
  expect(await row("Bông")).toHaveTextContent("Có người không được đón");
  const words = "Không được đón: Anh Ba (Bố)";
  expect(within(await openChild("Bông")).getByText(words)).toBeInTheDocument();
  const dialog = await choose("Bông", "Bà Sáu");
  expect(confirmIn(dialog)).toHaveAccessibleDescription(expect.stringContaining(words));
  await leave(dialog);
  expect(await openChild("Cún")).toHaveTextContent(
    "Không được đón: Anh Ba (Bố, nay không còn là phụ huynh của trẻ ở trường)",
  );
  expect(within(await openChild("Dâu")).getAllByText(/^Không được đón:/)).toHaveLength(1);
});

test("a Guardian barred since the list was read holds the hand-over to somebody else", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  await ready(confirmIn(dialog));
  door.children = [child(11, "Bông", { guardians: [MOTHER, BA] })];
  await leave(dialog);
  const again = await choose("Bông", "Bà Sáu");
  await waitFor(() => expect(confirmIn(again)).toHaveAttribute("aria-disabled", "true"));
  expect(await within(again).findByRole("alert")).toHaveTextContent("vừa thay đổi");
});

test("a Guardian named like somebody barred is marked, and warned of beside the control", async () => {
  const { handler } = doorApi([
    child(11, "Bông", { bars: [BAR], guardians: [{ ...MOTHER, same_name_as_barred: true }] }),
  ]);
  await renderApp(PAGE, handler);
  await openTab();
  expect(await openChild("Bông")).toHaveTextContent("Trùng tên với người không được đón.");
  expect(confirmIn(await choose("Bông", "Chị Hoa"))).toHaveAccessibleDescription(
    expect.stringContaining("Chị Hoa trùng tên với người không được đón"),
  );
});

test("a bar that is yet to begin says from when", async () => {
  const from_on = shiftDay(TODAY, 3);
  const { handler } = doorApi([child(11, "Bông", { bars: [{ ...BAR, from_on }] })]);
  await renderApp(PAGE, handler);
  await openTab();
  expect(await openChild("Bông")).toHaveTextContent(
    `Không được đón từ ${viDate(from_on)}: Ông Năm`,
  );
});

test("nothing can be confirmed before the list was read again", async () => {
  const { handler, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await openAndRead("Bông");
  const release = stallReads();
  const dialog = await choose("Bông", "Bà Sáu");
  const button = confirmIn(dialog);
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(dialog).toHaveTextContent("Đang đọc lại danh sách");
  fireEvent.click(button);
  await pause();
  expect(writes).toHaveLength(0);
  release();
  await ready(button);
});

test("a reading begun before the press is not the one a hand-over waits for", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await row("Bông");
  const before = door.reads;
  const release = stallReads();
  await openChild("Bông"); // reads the list, and is not answered yet
  const dialog = await choose("Bông", "Bà Sáu");
  release();
  await ready(confirmIn(dialog));
  expect(door.reads).toBe(before + 2);
});

test("a bar entered since the list was read holds the hand-over until it was seen in the list", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await openAndRead("Bông");
  const release = stallReads();
  const dialog = await choose("Bông", "Bà Sáu");
  door.children = [child(11, "Bông", { bars: [BAR] })];
  release();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Danh sách người đón vừa thay đổi",
  );
  fireEvent.click(confirmIn(dialog));
  await pause();
  expect(writes).toHaveLength(0);
  await leave(dialog);
  expect(await row("Bông")).toHaveTextContent("Không được đón: Ông Năm");
});

test.each([
  ["withdrawn", { permissions: [] }],
  ["barred", { collectors: [{ ...SAU, may_collect: false, ask_the_school: true }] }],
])("a permission %s a moment ago is not used", async (how, now) => {
  const { handler, door, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await openAndRead("Bông");
  const release = stallReads();
  const person = how === "withdrawn" ? "Chú Tư" : "Bà Sáu";
  const dialog = await choose("Bông", person);
  door.children = [child(11, "Bông", now)];
  release();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    `${person} không được đón Bông lúc này. Không giao trẻ.`,
  );
  fireEvent.click(confirmIn(dialog));
  await pause();
  expect(writes).toHaveLength(0);
});

test("one a colleague has recorded meanwhile is named, and not recorded over", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")]);
  const { queryClient } = await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Chị Hoa");
  await ready(confirmIn(dialog));
  door.children = [child(11, "Bông", { hand_over: handed() })];
  await act(() => queryClient.invalidateQueries());
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Đã có người ghi: Bà Sáu");
  fireEvent.click(confirmIn(dialog));
  await pause();
  expect(writes).toHaveLength(0);
});

test("a list that cannot be read again records nothing, and says so", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  await row("Bông");
  door.fail = true;
  const dialog = await choose("Bông", "Bà Sáu");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không đọc lại được danh sách nên chưa ghi được.",
  );
  fireEvent.click(confirmIn(dialog));
  await pause();
  expect(writes).toHaveLength(0);
});

test("without a connection nothing is recorded, and the list says that it may be old", async () => {
  const { handler } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  await ready(confirmIn(dialog));
  let tried: Request[] = [];
  act(() => void (tried = goOffline()));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không có mạng");
  fireEvent.click(confirmIn(dialog));
  await pause();
  expect(tried.filter((r) => r.method === "POST")).toHaveLength(0);
  await leave(dialog);
  const alert = within(await panel()).getByRole("alert");
  expect(alert).toHaveTextContent("Không có mạng: chưa ghi được ai đón trẻ.");
  expect(alert).toHaveTextContent("có thể đã cũ");
  // The open card is far below that line on a phone.
  expect(await row("Bông")).toHaveTextContent("Bản đọc trước đó, có thể đã cũ.");
  act(() => onlineManager.setOnline(true));
});

test("a list left open says when it was read and that it may be old, and can be read again", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  vi.useFakeTimers({ now: new Date(`${TODAY}T02:00:00Z`), toFake: ["Date"] });
  await renderApp(PAGE, handler);
  const list = await openTab();
  await waitFor(() => expect(list).toHaveTextContent("Đọc lúc 09:00."));
  expect(list).not.toHaveTextContent("có thể đã cũ");
  vi.setSystemTime(new Date(`${TODAY}T09:00:00Z`));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(list).toHaveTextContent("có thể đã cũ"));
  const before = door.reads;
  fireEvent.click(within(list).getByRole("button", { name: "Đọc lại" }));
  await waitFor(() => expect(list).toHaveTextContent("Đọc lúc 16:00."));
  expect(door.reads).toBeGreaterThan(before);
  expect(list).not.toHaveTextContent("có thể đã cũ");
});

test("on a page left open past midnight nobody is handed over", async () => {
  const { handler } = doorApi([child(11, "Bông")]);
  vi.useFakeTimers({ now: new Date(`${TODAY}T09:00:00Z`), toFake: ["Date"] });
  await renderApp(PAGE, handler);
  await openTab();
  await openChild("Bông");
  vi.setSystemTime(new Date(`${shiftDay(TODAY, 1)}T01:00:00Z`));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Giao cho/ })).not.toBeInTheDocument(),
  );
  expect(screen.queryByText("0987654321")).not.toBeInTheDocument();
});

test.each([
  ["Bỏ khỏi danh sách, Bông, Bà Sáu", LAN, "Bà Sáu không còn trong"],
  ["Bỏ chặn, Ông Năm, theo quyết định của tòa", PRINCIPAL, "Đã bỏ chặn"],
])(
  "the empty lists of a day that is over do not say that it was done (%s)",
  async (name, me, done) => {
    const { handler, door, writes } = doorApi([child(11, "Bông", { bars: [BAR] })], me);
    vi.useFakeTimers({ now: new Date(`${TODAY}T09:00:00Z`), toFake: ["Date"] });
    const { queryClient } = await renderApp(PAGE, handler);
    await openTab();
    fireEvent.click(within(await openChild("Bông")).getByRole("button", { name }));
    await screen.findByRole("dialog");
    // The server is past midnight; the page has not looked at the clock yet.
    vi.setSystemTime(new Date(`${shiftDay(TODAY, 1)}T01:00:00Z`));
    const none = { bars: [], guardians: [], collectors: [], permissions: [] };
    door.children = [child(11, "Bông", none)];
    await act(() => queryClient.invalidateQueries());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent(document, new Event("visibilitychange"));
    await pause();
    expect(document.body).not.toHaveTextContent(done);
    expect(writes).toHaveLength(0);
  },
);

test("a hand-over that was not recorded is not shown as done", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  door.answer = () => ({ status: 503 });
  await press(dialog);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.queryByText(/Đã đón/)).not.toBeInTheDocument();
  await leave(dialog);
  expect(await panel()).toHaveTextContent("Còn 1 trẻ chưa được đón.");
});

test("a hand-over whose answer was lost is read again, not recorded twice", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  door.answer = () => {
    door.children = [child(11, "Bông", { hand_over: handed({ by_name: "Cô Lan" }) })];
    return { status: 502 };
  };
  await press(dialog);
  await closed();
  expect(await row("Bông")).toHaveTextContent("Đã đón: Bà Sáu");
  expect(writes).toHaveLength(1);
});

test("when neither the answer nor the list came back, nobody is told that it was recorded", async () => {
  const { handler, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  door.answer = () => {
    door.fail = true;
    return { status: 502 };
  };
  await press(dialog);
  await waitFor(() =>
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Chưa biết lần ghi vừa rồi đã được lưu hay chưa",
    ),
  );
  expect(confirmIn(dialog)).toHaveAttribute("aria-disabled", "true");
});

test("two presses record one hand-over", async () => {
  const { handler, writes } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Bà Sáu");
  const button = confirmIn(dialog);
  await ready(button);
  act(() => {
    button.click();
    button.click();
  });
  await closed();
  expect(writes).toHaveLength(1);
});

test.each([
  ["handover_may_collect", "Bà Sáu không được đón Bông lúc này. Không giao trẻ."],
  ["handover_once_per_child_day", "Người khác vừa ghi"],
  ["handover_corrected_once", "Người khác vừa ghi"],
  ["handover_child_is_present", "Trẻ chưa được điểm danh có mặt."],
  ["handover_is_today", "Chỉ ghi được trong ngày."],
])(
  "a refused hand-over (%s) is said in words, and nothing is shown as done",
  async (rule, words) => {
    const { handler, door } = doorApi([child(11, "Bông")]);
    await renderApp(PAGE, handler);
    await openTab();
    const dialog = await choose("Bông", "Bà Sáu");
    door.answer = () => ({ status: 400, body: { constraint: [rule] } });
    await press(dialog);
    expect(await within(dialog).findByText(new RegExp(words))).toBeInTheDocument();
    await leave(dialog);
    expect(await row("Bông")).toHaveTextContent("Chưa được đón");
  },
);

// --- corrections ----------------------------------------------------------------------------------

test("a hand-over to somebody else than was recorded corrects that one", async () => {
  const { handler, writes } = doorApi([child(11, "Bông", { hand_over: handed() })]);
  await renderApp(PAGE, handler);
  await openTab();
  const dialog = await choose("Bông", "Chị Hoa", "Sửa thành người này");
  expect(dialog).toHaveTextContent(
    "Người đã đón Bông là Chị Hoa (Mẹ), số điện thoại 0912000005, không phải Bà Sáu.",
  );
  await press(dialog, "Lưu, phụ huynh thấy ngay");
  await closed();
  expect(writes[0]!.body).toEqual({ student: 11, guardian: 31, corrects: 80 });
});

test("one recorded by mistake is taken back, the child is left again, and the next one corrects that", async () => {
  const { handler, writes } = doorApi([child(11, "Bông", { hand_over: handed() })]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  fireEvent.click(within(bong).getByRole("button", { name: "Ghi nhầm, Bông chưa được đón" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(
    "Chưa ai đón Bông. Lần ghi Bà Sáu đón (Cô Mai ghi lúc 16:05) là ghi nhầm.",
  );
  await press(dialog, "Ghi là chưa được đón");
  await closed();
  expect(writes[0]!.body).toEqual({ student: 11, was_handed_over: false, corrects: 80 });
  expect(await panel()).toHaveTextContent("Còn 1 trẻ chưa được đón.");
  expect(await row("Bông")).toHaveTextContent(
    "Chưa được đón. Cô Lan đã sửa lần ghi nhầm trước đó lúc 16:20.",
  );
  await press(await choose("Bông", "Chị Hoa"));
  await closed();
  expect(writes[1]!.body).toEqual({ student: 11, guardian: 31, corrects: 91 });
});

test("a child taken back by a colleague is handed over with that row named", async () => {
  const { handler, writes } = doorApi([child(11, "Bông", { taken_back: back() })]);
  await renderApp(PAGE, handler);
  await openTab();
  await press(await choose("Bông", "Chị Hoa"));
  await closed();
  expect(writes[0]!.body).toEqual({ student: 11, guardian: 31, corrects: 81 });
});

test("a collected child marked absent since is only taken back", async () => {
  const { handler } = doorApi([
    child(11, "Bông", { hand_over: handed(), status: "absent_excused" }),
  ]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  expect(within(bong).getByRole("button", { name: /^Ghi nhầm/ })).toBeInTheDocument();
  expect(within(bong).queryByRole("button", { name: /^Sửa thành/ })).not.toBeInTheDocument();
});

test.each([
  ["absent_excused", "Vắng có phép"],
  [null, "Điểm danh có mặt rồi mới ghi được người đón."],
] as const)("a child marked %s is not handed over", async (status, words) => {
  const { handler } = doorApi([child(11, "Bông", { status })]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  expect(bong).toHaveTextContent(words);
  expect(within(bong).queryByRole("button", { name: /^Giao/ })).not.toBeInTheDocument();
});

// --- other readers, other days --------------------------------------------------------------------

test("a day before today says who collected, and no more", async () => {
  const yesterday = shiftDay(TODAY, -1);
  const none = { guardians: [], collectors: [], permissions: [] };
  const { handler } = doorApi(
    [child(11, "Bông", { ...none, hand_over: handed({ on: yesterday }) }), child(12, "Cún", none)],
    LAN,
    yesterday,
  );
  await renderApp(`/classes/5/days/${yesterday}`, handler);
  await openTab();
  expect(await row("Bông")).toHaveTextContent("Đã đón: Bà Sáu");
  expect(await row("Cún")).toHaveTextContent("Không ghi ai đón.");
  expect(within(await row("Bông")).queryByRole("button")).not.toBeInTheDocument();
});

test("a list that cannot be read is said, never shown as nobody", async () => {
  const { handler, door } = doorApi([]);
  door.fail = true;
  await renderApp(PAGE, handler);
  const list = await openTab();
  expect(await within(list).findByRole("alert")).toHaveTextContent(
    "Không tải được danh sách đón trẻ.",
  );
  expect(list).not.toHaveTextContent("chưa có trẻ");
});

test("the principal board reads, bars somebody and ends a bar, and hands nobody over", async () => {
  const { handler, writes } = doorApi([child(11, "Bông", { bars: [BAR] })], PRINCIPAL);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  expect(within(bong).queryByRole("button", { name: /^(Giao|Thêm người đón|Bỏ khỏi)/ })).toBeNull();
  fireEvent.click(within(bong).getByRole("button", { name: "Thêm người không được đón Bông" }));
  const dialog = await screen.findByRole("dialog", { name: "Người không được đón Bông" });
  expect(dialog).toHaveTextContent("máy không tự chặn");
  fireEvent.change(within(dialog).getByLabelText("Ai không được đón"), {
    target: { value: "Anh Ba" },
  });
  fireEvent.change(within(dialog).getByLabelText("Là phụ huynh nào của trẻ"), {
    target: { value: "31" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));
  await closed();
  expect(writes[0]!.path).toBe("/api/preschool/students/11/pickup-bars/");
  for (const part of ['name="who"', "Anh Ba", 'name="guardian"', "31", 'name="from_on"', TODAY])
    expect(writes[0]!.body).toContain(part);
  expect(writes[0]!.body).not.toContain('name="document"');
  fireEvent.click(within(await row("Bông")).getByRole("button", { name: /^Bỏ chặn/ }));
  const end = await screen.findByRole("dialog");
  expect(end).toHaveTextContent("Ông Năm, theo quyết định của tòa");
  fireEvent.click(within(end).getByRole("button", { name: "Bỏ chặn" }));
  await closed();
  expect(writes[1]!.path).toBe("/api/preschool/pickup-bars/71/end/");
});

test("whom to bar is chosen by relation and phone, not by the name alone", async () => {
  const { handler } = doorApi([child(11, "Bông", { guardians: [MOTHER, BA] })], PRINCIPAL);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  fireEvent.click(within(bong).getByRole("button", { name: "Thêm người không được đón Bông" }));
  const dialog = await screen.findByRole("dialog");
  for (const name of [
    "Chị Hoa (Mẹ), số điện thoại 0912000005",
    "Anh Ba (Bố), số điện thoại 0912000006",
  ])
    expect(within(dialog).getByRole("option", { name })).toBeInTheDocument();
});

async function sendBar() {
  const bong = await openChild("Bông");
  fireEvent.click(within(bong).getByRole("button", { name: "Thêm người không được đón Bông" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Ai không được đón"), {
    target: { value: " Ông Năm " },
  });
  const save = within(dialog).getByRole("button", { name: "Lưu" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  return { dialog, save };
}

test("a bar whose answer was lost is found in the list, not entered twice", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")], PRINCIPAL);
  await renderApp(PAGE, handler);
  await openTab();
  door.answer = () => {
    const bar = { ...BAR, id: 72, who: "Ông Năm", has_document: false };
    door.children = [child(11, "Bông", { bars: [bar] })];
    return { status: 502 };
  };
  await sendBar();
  await closed();
  expect(within(await panel()).getByRole("status")).toHaveTextContent(
    "Đã lưu người không được đón",
  );
  expect(writes).toHaveLength(1);
});

test("a bar whose answer was lost is not sent again before the list was read", async () => {
  const { handler, door, writes } = doorApi([child(11, "Bông")], PRINCIPAL);
  await renderApp(PAGE, handler);
  await openTab();
  door.answer = () => {
    door.fail = true;
    return { status: 502 };
  };
  const { dialog, save } = await sendBar();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  await waitFor(() => expect(save).toBeEnabled());
  const again = async () => {
    const before = door.reads;
    fireEvent.click(save);
    await waitFor(() => expect(door.reads).toBeGreaterThan(before));
    await pause();
    await waitFor(() => expect(save).toBeEnabled());
  };
  await again();
  door.fail = false; // it was not saved: once the list says so it can be sent
  await again();
  expect(writes).toHaveLength(1);
  door.answer = undefined;
  fireEvent.click(save);
  await closed();
  expect(writes).toHaveLength(2);
});

test("a teacher does not bar, and lists somebody from tomorrow on, with a photo", async () => {
  const { handler, writes, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  expect(within(bong).queryByRole("button", { name: /không được đón/ })).toBeNull();
  fireEvent.click(within(bong).getByRole("button", { name: "Thêm người đón Bông" }));
  const dialog = await screen.findByRole("dialog", { name: "Thêm người đón Bông" });
  const from = within(dialog).getByLabelText("Được đón từ ngày");
  expect(from).toHaveValue(shiftDay(TODAY, 1));
  expect(from).toHaveAttribute("min", shiftDay(TODAY, 1));
  const type = (label: string, value: string) =>
    fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  type("Họ tên", "Bác Tám");
  type("Quan hệ với trẻ", "Bác");
  type("Số điện thoại", "12");
  door.answer = () => ({ status: 400, body: { phone: ["invalid_phone"] } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Thêm vào danh sách" }));
  expect(await within(dialog).findByText(/^Số điện thoại chưa đúng/)).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Họ tên")).toHaveValue("Bác Tám");
  type("Số điện thoại", "0987654399");
  const photo = new NodeFile(["x"], "tam.jpg", { type: "image/jpeg" }) as unknown as File;
  fireEvent.change(within(dialog).getByLabelText(/^Ảnh/), { target: { files: [photo] } });
  door.answer = () => ({ status: 201, body: { id: 54, name: "Bác Tám", ask_the_school: false } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Thêm vào danh sách" }));
  await closed();
  expect(writes[1]!.path).toBe("/api/preschool/students/11/collectors/");
  for (const part of ["Bác Tám", "0987654399", shiftDay(TODAY, 1), 'name="photo"'])
    expect(writes[1]!.body).toContain(part);
});

test("a teacher takes somebody off the list, by an answer without a body", async () => {
  const { handler, writes, door } = doorApi([child(11, "Bông")]);
  await renderApp(PAGE, handler);
  await openTab();
  const bong = await openChild("Bông");
  fireEvent.click(within(bong).getByRole("button", { name: "Bỏ khỏi danh sách, Bông, Bà Sáu" }));
  const dialog = await screen.findByRole("dialog", { name: "Bỏ Bà Sáu khỏi danh sách đón Bông?" });
  expect(dialog).toHaveTextContent("Giấy phép đón một ngày của phụ huynh, nếu có, vẫn còn.");
  door.answer = () => {
    door.fail = true; // the list cannot be read after it
    return { status: 204 };
  };
  fireEvent.click(within(dialog).getByRole("button", { name: "Bỏ khỏi danh sách" }));
  await closed();
  expect(writes[0]!.path).toBe("/api/preschool/collectors/51/end/");
  expect(within(await row("Bông")).queryByText("Bà Sáu")).not.toBeInTheDocument();
});

test("phones, names and photos are kept in no storage, title or address", async () => {
  const { handler } = doorApi([child(11, "Bông")]);
  const { calls, history } = await renderApp(PAGE, handler);
  await openTab();
  await press(await choose("Bông", "Bà Sáu"));
  await closed();
  const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title]);
  const seen = [kept, history.location.href, ...calls.map((r) => decodeURIComponent(r.url))].join();
  expect(seen).not.toMatch(/0987654321|Sáu|Bông/);
});
