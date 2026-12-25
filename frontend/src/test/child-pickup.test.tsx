import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { File as NodeFile } from "node:buffer";
import type { components } from "@/api/schema";
import { shiftDay, viDate } from "@/lib/attendance";
import { TODAY } from "./class-day-fixtures";
import { chooseChild, goOffline, ME, type Reply, renderApp, stallReads } from "./render-app";

type Collector = components["schemas"]["Collector"];
type DayPermission = components["schemas"]["DayPermission"];
type HandOver = components["schemas"]["HandOver"];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const BONG = { id: 11, name: "Bông", form: "preschool", class_name: "Mầm", left: false };
const CUN = { id: 12, name: "Cún", form: "preschool", class_name: "Chồi", left: false };
const GUARDIAN = {
  ...ME,
  capabilities: [
    {
      action: "pickup.manage",
      scopes: [{ kind: "linked", access: "write", students: [11, 12] }],
    },
  ],
};
const TOMORROW = shiftDay(TODAY, 1);
const collector = (over: Partial<Collector> = {}): Collector => ({
  id: 51,
  name: "Bà Sáu",
  relation: "Bà ngoại",
  phone: "0987654321",
  has_photo: true,
  from_on: TODAY,
  added_by_name: "Chị Hoa",
  added_by: "guardian",
  ask_the_school: false,
  ...over,
});
const permission = (over: Partial<DayPermission> = {}): DayPermission => ({
  id: 61,
  on: TODAY,
  name: "Chú Tư",
  phone: "0987654322",
  given_by_name: "Chị Hoa",
  used: false,
  ask_the_school: false,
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
const ASK = { status: 403, body: { detail: "ask_the_school" } };

/** The portal of a Guardian of two Preschool children; a test changes `home` behind the page. */
function homeApi() {
  const home = {
    collectors: { 11: [collector()], 12: [] } as Record<number, Collector[]>,
    permissions: { 11: [], 12: [] } as Record<number, DayPermission[]>,
    handovers: { 11: [], 12: [] } as Record<number, HandOver[]>,
    barred: false,
    fail: false,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
  };
  const writes: { path: string; body: any }[] = [];
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: GUARDIAN };
    if (path === "/api/portal/children/") return { status: 200, body: [BONG, CUN] };
    if (path === "/api/setup/leave-requests/children/") return { status: 200, body: [] };
    if (path === "/api/setup/notices/") return { status: 200, body: [] };
    if (/\/(activities|medicine|channels)\/$/.test(path)) return { status: 200, body: [] };
    if (path.endsWith("/days/"))
      return { status: 200, body: { month: TODAY.slice(0, 7), days: [] } };
    if (path.endsWith("/today/"))
      return {
        status: 200,
        body: { on: TODAY, periods: [], day_attendance: { status: "present", arrived_at: null } },
      };
    const id = Number(path.split("/")[4]);
    if (r.method === "GET") {
      if (home.fail) return { status: 500 };
      if (home.barred) return ASK;
      if (path.endsWith("/collectors/")) return { status: 200, body: home.collectors[id] };
      if (path.endsWith("/day-permissions/")) return { status: 200, body: home.permissions[id] };
      if (path.endsWith("/handovers/")) return { status: 200, body: home.handovers[id] };
      return;
    }
    const text = await r.clone().text();
    const json = r.headers.get("content-type")?.includes("json") && text;
    writes.push({ path, body: json ? JSON.parse(text) : text });
    if (home.answer) return home.answer();
    if (path.endsWith("/withdraw/")) {
      home.permissions[id] = [];
      return { status: 204 };
    }
    if (path.endsWith("/end/")) {
      home.collectors[id] = [];
      return { status: 204 };
    }
    if (path.endsWith("/day-permissions/")) {
      const created = permission({ ...JSON.parse(text), id: 62 });
      home.permissions[id] = [...home.permissions[id]!, created];
      return { status: 201, body: created };
    }
    const created = collector({ id: 52, name: "Bác Tám" });
    home.collectors[id] = [...home.collectors[id]!, created];
    return { status: 201, body: created };
  };
  return { home, writes, handler };
}
const block = () => screen.findByRole("region", { name: "Đón trẻ" });
const button = async (name: string | RegExp) =>
  within(await block()).findByRole("button", { name });
async function dialogOf(name: string | RegExp) {
  fireEvent.click(await button(name));
  return screen.findByRole("dialog");
}
const type = (dialog: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const press = (dialog: HTMLElement, name: string | RegExp) =>
  fireEvent.click(within(dialog).getByRole("button", { name }));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const ONE_DAY = "Cho người khác đón một ngày";

// --- who collected the child ----------------------------------------------------------------------

test("today and the days before say who collected the child, and who wrote it", async () => {
  const { home, handler } = homeApi();
  const yesterday = shiftDay(TODAY, -1);
  home.handovers[11] = [
    handed(),
    handed({ id: 79, on: yesterday, kind: "guardian", name: "Chị Hoa" }),
  ];
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  const today = (await within(region).findByText(/^Hôm nay/)).closest("li")!;
  expect(today).toHaveTextContent("Bà Sáu (trong danh sách) đã đón. Cô Mai ghi lúc 16:05.");
  expect(
    within(region)
      .getByText(new RegExp(viDate(yesterday)))
      .closest("li"),
  ).toHaveTextContent("Chị Hoa (phụ huynh) đã đón.");
});

test("a child without a record is said to have none, not to be left", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const today = (await within(await block()).findByText(/^Hôm nay/)).closest("li")!;
  // The teacher may write it down later.
  expect(today).toHaveTextContent("Chưa ghi ai đón.");
});

test("one taken back says first that the child is not collected, then what was a mistake", async () => {
  const { home, handler } = homeApi();
  home.handovers[11] = [
    handed({
      id: 81,
      time: "16:10:00",
      kind: null,
      name: null,
      was_handed_over: false,
      corrects: 80,
      by_name: "Cô Lan",
    }),
    handed(),
  ];
  await renderApp("/guardian?part=pickup", handler);
  const today = (await within(await block()).findByText(/^Hôm nay/)).closest("li")!;
  expect(today.textContent).toMatch(/^Hôm nay.*Chưa ghi ai đón\./);
  expect(today).toHaveTextContent(
    "Lần ghi lúc 16:05 (Bà Sáu đón) là ghi nhầm, Cô Lan đã sửa lúc 16:10. Lúc đó trẻ chưa được đón.",
  );
  expect(today).not.toHaveTextContent("Bà Sáu (trong danh sách) đã đón");
});

test("one put right names who did collect the child", async () => {
  const { home, handler } = homeApi();
  home.handovers[11] = [
    handed({ id: 82, time: "16:20:00", kind: "guardian", name: "Chị Hoa", corrects: 80 }),
    handed(),
  ];
  await renderApp("/guardian?part=pickup", handler);
  const today = (await within(await block()).findByText(/^Hôm nay/)).closest("li")!;
  expect(today).toHaveTextContent("Chị Hoa (phụ huynh) đã đón. Cô Mai ghi lúc 16:20.");
  expect(today).toHaveTextContent("Lần ghi lúc 16:05 (Bà Sáu đón) là ghi nhầm");
});

// --- a permission for a day -----------------------------------------------------------------------

test("a permission is given for the child and the day read back", async () => {
  const { handler, writes } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  await block();
  await chooseChild("Cún");
  const dialog = await dialogOf(ONE_DAY);
  expect(dialog).toHaveAccessibleName("Cho người khác đón Cún một ngày");
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "0987654322");
  expect(dialog).toHaveTextContent(`Chú Tư được đón Cún hôm nay`);
  type(dialog, "Ngày đón", TOMORROW);
  const said = `Chú Tư được đón Cún `;
  expect(dialog).toHaveTextContent(said);
  expect(dialog).toHaveTextContent(viDate(TOMORROW));
  expect(dialog).not.toHaveTextContent("hôm nay");
  const send = within(dialog).getByRole("button", { name: "Cho phép đón" });
  expect(send).toHaveAccessibleDescription(expect.stringContaining(viDate(TOMORROW)));
  fireEvent.click(send);
  await closed();
  expect(writes).toEqual([
    {
      path: "/api/portal/children/12/day-permissions/",
      body: { on: TOMORROW, name: "Chú Tư", phone: "0987654322" },
    },
  ]);
  const region = await block();
  expect(within(region).getByRole("status")).toHaveTextContent("Chú Tư được đón Cún");
  expect(await within(region).findByText("0987654322")).toBeInTheDocument();
});

test("only today and the 14 days after it can be chosen", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const on = within(await dialogOf(ONE_DAY)).getByLabelText("Ngày đón");
  expect(on).toHaveValue(TODAY);
  expect(on).toHaveAttribute("min", TODAY);
  expect(on).toHaveAttribute("max", shiftDay(TODAY, 14));
});

test("without a name, or for a day out of reach, the browser holds the permission", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  const submitted = vi.fn();
  dialog.addEventListener("submit", submitted);
  type(dialog, "Số điện thoại", "0987654322");
  press(dialog, "Cho phép đón");
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Ngày đón", shiftDay(TODAY, 15));
  press(dialog, "Cho phép đón");
  expect(submitted).not.toHaveBeenCalled();
  type(dialog, "Ngày đón", TOMORROW);
  press(dialog, "Cho phép đón");
  expect(submitted).toHaveBeenCalledOnce();
  await closed();
});

test("one saved that does not count says to ask the School, never that they may come", async () => {
  const { home, handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Anh Ba");
  type(dialog, "Số điện thoại", "0912000006");
  const refused = permission({ id: 63, name: "Anh Ba", ask_the_school: true });
  home.answer = () => {
    home.permissions[11] = [refused];
    return { status: 201, body: refused };
  };
  press(dialog, "Cho phép đón");
  await closed();
  const region = await block();
  expect(within(region).getByRole("status")).toHaveTextContent(
    "Anh Ba chưa đón được Bông. Hãy hỏi nhà trường.",
  );
  const item = (await within(region).findByText("Anh Ba")).closest("li")!;
  expect(item).toHaveTextContent("Không đón được. Hãy hỏi nhà trường.");
});

test("a permission that was not sent keeps what was typed; one that was, unanswered, is not given twice", async () => {
  const { home, handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "0987654322");
  home.answer = () => {
    home.permissions[11] = [permission()];
    return { status: 502 };
  };
  press(dialog, "Cho phép đón");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(within(dialog).getByLabelText("Họ tên")).toHaveValue("Chú Tư");
  home.answer = () => ({ status: 400, body: { constraint: ["daypermission_not_given_twice"] } });
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "Cho phép đón" })).toBeEnabled(),
  );
  press(dialog, "Cho phép đón");
  expect(
    await within(dialog).findByText("Số này đã được phép đón trong ngày đó. Xem trong danh sách."),
  ).toBeInTheDocument();
});

test("a typed permission does not go without a question", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  press(dialog, "Đóng");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByLabelText("Họ tên")).toHaveValue("Chú Tư");
  ask.mockReturnValue(true);
  press(dialog, "Đóng");
  await closed();
});

test("a permission is withdrawn when the server says so, by an answer without a body", async () => {
  const { home, handler, writes } = homeApi();
  home.permissions[11] = [permission()];
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(/^Rút giấy phép, Chú Tư/);
  expect(dialog).toHaveTextContent("Chú Tư, số điện thoại 0987654322, đón Bông hôm nay");
  expect(dialog).toHaveTextContent("Nếu có tên trong danh sách người đón thì vẫn đón được.");
  home.answer = () => ({ status: 503 });
  press(dialog, "Rút giấy phép");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  home.answer = () => {
    home.fail = true; // the list cannot be read after it
    return { status: 204 };
  };
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "Rút giấy phép" })).toBeEnabled(),
  );
  press(dialog, "Rút giấy phép");
  await closed();
  expect(writes.at(-1)!.path).toBe("/api/portal/children/11/day-permissions/61/withdraw/");
  const region = await block();
  expect(within(region).getByRole("status")).toHaveTextContent(
    "Đã rút giấy phép: Chú Tư đón Bông hôm nay",
  );
  expect(within(region).queryByText("0987654322")).not.toBeInTheDocument();
});

test("a withdrawal whose answer was lost is read again", async () => {
  const { home, handler, writes } = homeApi();
  home.permissions[11] = [permission()];
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(/^Rút giấy phép/);
  home.answer = () => {
    home.permissions[11] = [];
    return { status: 502 };
  };
  press(dialog, "Rút giấy phép");
  await closed();
  expect(within(await block()).getByRole("status")).toHaveTextContent("Đã rút giấy phép: Chú Tư");
  expect(writes).toHaveLength(1);
});

test("one that left the list because its day is over is not said to be withdrawn", async () => {
  const { home, handler } = homeApi();
  home.permissions[11] = [permission()];
  vi.useFakeTimers({ now: new Date(`${TODAY}T09:00:00Z`), toFake: ["Date"] });
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(/^Rút giấy phép/);
  vi.setSystemTime(new Date(`${shiftDay(TODAY, 1)}T01:00:00Z`));
  fireEvent(document, new Event("visibilitychange"));
  home.permissions[11] = [];
  home.answer = () => ({ status: 502 });
  press(dialog, "Rút giấy phép");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeEnabled());
  expect(screen.queryByText(/^Đã rút/)).not.toBeInTheDocument();
});

test("one used meanwhile is not withdrawn, and who collected the child is read", async () => {
  const { home, handler } = homeApi();
  home.permissions[11] = [permission()];
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(/^Rút giấy phép/);
  home.answer = () => {
    home.permissions[11] = [permission({ used: true })];
    home.handovers[11] = [handed({ kind: "permission", name: "Chú Tư" })];
    return { status: 400, body: { constraint: ["daypermission_not_used"] } };
  };
  press(dialog, "Rút giấy phép");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Không rút được: giấy phép này đã được ghi một lần.",
  );
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeEnabled());
  press(dialog, "Đóng");
  await closed();
  const region = await block();
  expect(within(region).queryByRole("status")).toHaveTextContent("");
  // The hand-over may have been put right since: it does not say that this person came.
  expect(
    await within(region).findByText("Giấy phép đã được ghi một lần, không dùng lại được."),
  ).toBeInTheDocument();
  expect(region).toHaveTextContent("Chú Tư (được phép đón một ngày) đã đón.");
  expect(within(region).queryByRole("button", { name: /^Rút giấy phép/ })).not.toBeInTheDocument();
});

test("one used since the list was read says so as the question opens", async () => {
  const { home, handler, writes } = homeApi();
  home.permissions[11] = [permission()];
  await renderApp("/guardian?part=pickup", handler);
  await button(/^Rút giấy phép/);
  home.permissions[11] = [permission({ used: true })];
  const dialog = await dialogOf(/^Rút giấy phép/);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không rút được");
  expect(within(dialog).getByRole("button", { name: "Rút giấy phép" })).toBeDisabled();
  expect(writes).toHaveLength(0);
});

// --- the list -------------------------------------------------------------------------------------

test("who is on the list, who added them, and what no longer holds", async () => {
  const { home, handler } = homeApi();
  home.collectors[11] = [
    collector(),
    collector({ id: 52, name: "Cô Bảy", added_by: "former_guardian", added_by_name: "Anh Ba" }),
    collector({ id: 53, name: "Dì Chín", added_by: "school", added_by_name: "Cô Mai" }),
    collector({ id: 54, name: "Ông Mười", ask_the_school: true }),
    collector({ id: 55, name: "Bác Một", from_on: TOMORROW, has_photo: false }),
  ];
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  const item = async (name: string) => (await within(region).findByText(name)).closest("li")!;
  expect(within(await item("Bà Sáu")).getByRole("img", { name: "Ảnh của Bà Sáu" })).toHaveAttribute(
    "src",
    "/api/portal/children/11/collectors/51/photo/",
  );
  expect(await item("Cô Bảy")).toHaveTextContent(
    "Anh Ba thêm, nay không còn là phụ huynh của trẻ ở trường. Người này vẫn đón được trẻ.",
  );
  expect(await item("Dì Chín")).toHaveTextContent("Giáo viên Cô Mai thêm theo lời phụ huynh");
  expect(await item("Ông Mười")).toHaveTextContent("Không đón được. Hãy hỏi nhà trường.");
  expect(await item("Bác Một")).toHaveTextContent(`Đón được từ ${viDate(TOMORROW)}`);
});

test("somebody is put on the list of the child on the screen, with a photo", async () => {
  const { handler, writes } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf("Thêm người đón");
  expect(dialog).toHaveAccessibleName("Thêm người đón Bông");
  expect(within(dialog).getByLabelText("Được đón từ ngày")).toHaveValue(TODAY);
  type(dialog, "Họ tên", "Bác Tám");
  type(dialog, "Quan hệ với trẻ", "Bác");
  type(dialog, "Số điện thoại", "0987654399");
  const photo = new NodeFile(["x"], "tam.jpg", { type: "image/jpeg" }) as unknown as File;
  fireEvent.change(within(dialog).getByLabelText(/^Ảnh/), { target: { files: [photo] } });
  press(dialog, "Thêm vào danh sách");
  await closed();
  expect(writes[0]!.path).toBe("/api/portal/children/11/collectors/");
  for (const part of ["Bác Tám", "0987654399", TODAY, 'name="photo"'])
    expect(writes[0]!.body).toContain(part);
  expect(within(await block()).getByRole("status")).toHaveTextContent(
    "Đã thêm Bác Tám vào danh sách đón Bông.",
  );
});

test.each([
  [{ photo: ["unsupported_type"] }, "Tệp này không phải hình"],
  [{ phone: ["invalid_phone"] }, "Số điện thoại chưa đúng"],
  [{ constraint: ["collector_once_on_the_list"] }, "Số này đã có trong danh sách của trẻ"],
])("a refused addition (%j) is said at its field, the text kept", async (body, words) => {
  const { home, handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf("Thêm người đón");
  type(dialog, "Họ tên", "Bác Tám");
  type(dialog, "Quan hệ với trẻ", "Bác");
  type(dialog, "Số điện thoại", "0987654399");
  home.answer = () => ({ status: 400, body });
  press(dialog, "Thêm vào danh sách");
  expect(await within(dialog).findByText(new RegExp(words))).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Họ tên")).toHaveValue("Bác Tám");
});

test("the refused field has the focus once it can be typed in again", async () => {
  const { home, handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "12");
  home.answer = () => ({ status: 400, body: { phone: ["invalid_phone"] } });
  const release = stallReads();
  press(dialog, "Cho phép đón");
  const phone = within(dialog).getByLabelText("Số điện thoại");
  await waitFor(() => expect(phone).toBeInvalid());
  await waitFor(() => expect(phone).toBeDisabled()); // until the lists are read again
  phone.blur(); // as a browser does with a field that is disabled
  release();
  await waitFor(() => expect(phone).toBeEnabled());
  expect(phone).toHaveFocus();
});

test("a later reading does not send the focus back from another field gone to since the refusal", async () => {
  const { home, handler } = homeApi();
  const { queryClient } = await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "12");
  home.answer = () => ({ status: 400, body: { phone: ["invalid_phone"] } });
  press(dialog, "Cho phép đón");
  const phone = within(dialog).getByLabelText("Số điện thoại");
  await waitFor(() => expect(phone).toBeInvalid());
  await waitFor(() => expect(phone).toHaveFocus());
  const name = within(dialog).getByLabelText("Họ tên");
  name.focus();
  const release = stallReads();
  void queryClient.invalidateQueries();
  await waitFor(() => expect(phone).toBeDisabled());
  name.blur(); // as a browser does with a disabled field
  release();
  await waitFor(() => expect(phone).toBeEnabled());
  expect(phone).not.toHaveFocus();
});

test("the focus goes back to the button that was pressed", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  for (const name of [ONE_DAY, "Thêm người đón"]) {
    (await button(name)).focus();
    press(await dialogOf(name), "Đóng");
    await closed();
    expect(await button(name)).toHaveFocus();
  }
});

test("a photo that did not load is asked for again with the lists", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  fireEvent.error(await within(region).findByRole("img", { name: "Ảnh của Bà Sáu" }));
  expect(within(region).getByText("Không tải được ảnh")).toBeInTheDocument();
  fireEvent.click(within(region).getByRole("button", { name: "Đọc lại" }));
  expect(await within(region).findByRole("img", { name: "Ảnh của Bà Sáu" })).toBeInTheDocument();
});

test("somebody is taken off the list", async () => {
  const { handler, writes } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf("Bỏ khỏi danh sách, Bà Sáu");
  expect(dialog).toHaveAccessibleName("Bỏ Bà Sáu khỏi danh sách đón Bông?");
  // Off the list is not the same as may not collect.
  expect(dialog).toHaveTextContent("Giấy phép đón một ngày, nếu có, phải rút riêng.");
  press(dialog, "Bỏ khỏi danh sách");
  await closed();
  expect(writes[0]!.path).toBe("/api/portal/children/11/collectors/51/end/");
  expect(await within(await block()).findByText(/Chưa có ai ngoài phụ huynh/)).toBeInTheDocument();
});

test("a page left open since the morning says when it was read and that it may be old", async () => {
  const { home, handler } = homeApi();
  vi.useFakeTimers({ now: new Date(`${TODAY}T02:00:00Z`), toFake: ["Date"] });
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  await waitFor(() => expect(region).toHaveTextContent("Đọc lúc 09:00."));
  expect(region).not.toHaveTextContent("có thể đã cũ");
  vi.setSystemTime(new Date(`${TODAY}T09:10:00Z`));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(region).toHaveTextContent("Có thể đã cũ."));
  home.handovers[11] = [handed()];
  fireEvent.click(within(region).getByRole("button", { name: "Đọc lại" }));
  await waitFor(() => expect(region).toHaveTextContent("Đọc lúc 16:10."));
  expect(region).not.toHaveTextContent("Có thể đã cũ.");
  expect(region).toHaveTextContent("Bà Sáu (trong danh sách) đã đón.");
});

test("without a connection a permission is not sent later by itself, and what was typed stays", async () => {
  const { handler, writes } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "0987654322");
  let tried: Request[] = [];
  act(() => void (tried = goOffline()));
  press(dialog, "Cho phép đón");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(within(dialog).getByRole("button", { name: "Đóng" })).toBeEnabled();
  expect(within(dialog).getByLabelText("Họ tên")).toHaveValue("Chú Tư");
  const posts = () => tried.filter((r) => r.method === "POST").length;
  expect(posts()).toBe(1);
  await act(async () => onlineManager.setOnline(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(posts()).toBe(1);
  expect(writes).toHaveLength(0);
});

// --- what must not be shown -----------------------------------------------------------------------

test("a Guardian the School does not let collect is told to ask it, and reads nothing", async () => {
  const { home, handler } = homeApi();
  home.barred = true;
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  expect(await within(region).findByText(/Hãy hỏi nhà trường/)).toBeInTheDocument();
  expect(within(region).queryByRole("button")).not.toBeInTheDocument();
  expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
});

test("a bar entered while the page is open takes the list away", async () => {
  const { home, handler } = homeApi();
  const { queryClient } = await renderApp("/guardian?part=pickup", handler);
  await within(await block()).findByText("Bà Sáu");
  home.barred = true;
  await act(() => queryClient.invalidateQueries());
  const region = await block();
  expect(await within(region).findByText(/Hãy hỏi nhà trường/)).toBeInTheDocument();
  expect(within(region).queryByText("Bà Sáu")).not.toBeInTheDocument();
  expect(within(region).queryByRole("button")).not.toBeInTheDocument();
});

test("what cannot be read is said, never shown as none", async () => {
  const { home, handler } = homeApi();
  home.fail = true;
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  expect(await within(region).findByRole("alert")).toHaveTextContent("Không tải được");
  expect(region).not.toHaveTextContent(/Chưa được đón|Chưa có ai/);
});

test("without a connection the page says that what it shows may be old", async () => {
  const { handler } = homeApi();
  await renderApp("/guardian?part=pickup", handler);
  const region = await block();
  await within(region).findByText("Bà Sáu");
  act(() => void goOffline());
  expect(await within(region).findByRole("alert")).toHaveTextContent("có thể đã cũ");
});

test("a child of another Level has no pick-up", async () => {
  const { handler } = homeApi();
  const { calls } = await renderApp("/guardian?part=pickup", (r) => {
    if (r.url.endsWith("/portal/children/"))
      return { status: 200, body: [{ ...BONG, form: "primary" }] };
    if (r.url.includes("/today/")) return { status: 200, body: { on: TODAY, periods: [] } };
    return handler(r);
  });
  expect(await screen.findByText("Hôm nay không có tiết học nào.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Đón trẻ" })).not.toBeInTheDocument();
  expect(calls.some((r) => /collectors|permissions|handovers/.test(r.url))).toBe(false);
});

test("what is typed of another person is kept in no storage, title or address", async () => {
  const { handler } = homeApi();
  const { calls, history } = await renderApp("/guardian?part=pickup", handler);
  const dialog = await dialogOf(ONE_DAY);
  type(dialog, "Họ tên", "Chú Tư");
  type(dialog, "Số điện thoại", "0987654322");
  press(dialog, "Cho phép đón");
  await closed();
  const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title]);
  const seen = [kept, history.location.href, ...calls.map((r) => decodeURIComponent(r.url))].join();
  expect(seen).not.toMatch(/098765|Tư|Sáu/);
});
