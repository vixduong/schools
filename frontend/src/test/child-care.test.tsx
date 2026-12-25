import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChildDayLog, ChildMedicine } from "@/api/portal";
import { shiftDay, viDate } from "@/lib/attendance";
import { BLANK, healthNote, TODAY } from "./class-day-fixtures";
import { chooseChild, ME, type Reply, renderApp, stallReads } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const BONG = { id: 11, name: "Bông", form: "preschool", class_name: "Mầm", left: false };
const CUN = { id: 12, name: "Cún", form: "preschool", class_name: "Chồi", left: false };
const GUARDIAN = {
  ...ME,
  capabilities: [
    {
      action: "medicine.request",
      scopes: [{ kind: "linked", access: "write", students: [11, 12] }],
    },
  ],
};
const MONTH = TODAY.slice(0, 7);
const dayOf = (on: string, over: Partial<ChildDayLog> = {}): ChildDayLog => ({
  on,
  log: { ...BLANK, at: `${on}T09:00:00Z`, by_name: "Cô Mai", corrected: false, meal: "all" },
  health_notes: [],
  ...over,
});
const request = (over: Partial<ChildMedicine> = {}): ChildMedicine => ({
  id: 40,
  from_on: TODAY,
  to_on: TODAY,
  medicine: "Siro ho Prospan",
  dose: "5 ml",
  when_to_give: "Sau bữa trưa",
  status: "open",
  withdrawn_at: null,
  in_force: true,
  given: [],
  ...over,
});
const giving = (over: Partial<ChildMedicine["given"][number]> = {}) => ({
  id: 60,
  on: TODAY,
  time: "11:30:00",
  was_given: true,
  note: "",
  corrects: null,
  corrected: false,
  by_name: "Cô Mai",
  ...over,
});

/** The portal of a Guardian of two Preschool children; a test changes `care` behind the page. */
function careApi() {
  const care = {
    days: {} as Record<string, ChildDayLog[]>, // by child and month: "11 2027-01"
    medicine: {} as Record<number, ChildMedicine[]>,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: undefined as string | undefined,
  };
  const writes: { path: string; body: any }[] = [];
  const handler = async (r: Request) => {
    const { pathname: path, searchParams } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: GUARDIAN };
    if (path === "/api/portal/children/") return { status: 200, body: [BONG, CUN] };
    if (path === "/api/setup/leave-requests/children/") return { status: 200, body: [] };
    if (path === "/api/setup/notices/") return { status: 200, body: [] };
    const id = Number(path.split("/")[4]);
    if (path.endsWith("/activities/")) return { status: 200, body: [] };
    if (path.endsWith("/today/"))
      return {
        status: 200,
        body: { on: TODAY, periods: [], day_attendance: { status: "present", arrived_at: null } },
      };
    if (care.fail && path.includes(care.fail)) return { status: 500 };
    if (path.endsWith("/days/")) {
      const month = searchParams.get("month") ?? MONTH;
      return { status: 200, body: { month, days: care.days[`${id} ${month}`] ?? [] } };
    }
    if (!path.includes("/medicine/")) return;
    if (r.method === "GET") return { status: 200, body: care.medicine[id] ?? [] };
    const text = await r.clone().text();
    writes.push({ path, body: text ? JSON.parse(text) : undefined });
    if (care.answer) return care.answer();
    if (path.endsWith("/withdraw/")) {
      const withdrawn = {
        ...request(),
        status: "withdrawn" as const,
        in_force: false,
        withdrawn_at: `${TODAY}T05:00:00Z`,
      };
      care.medicine[id] = [withdrawn];
      return { status: 200, body: withdrawn };
    }
    const created = request(JSON.parse(text));
    care.medicine[id] = [created, ...(care.medicine[id] ?? [])];
    return { status: 201, body: created };
  };
  return { care, writes, handler };
}
const days = () => screen.findByRole("region", { name: "Nhật ký ở lớp" });
const medicine = () => screen.findByRole("region", { name: "Nhờ trường cho thuốc" });
/** Both children read once: going from one to the other then shows no loading in between. */
async function seeBoth() {
  await medicine();
  for (const name of ["Cún", "Bông"]) {
    await chooseChild(name);
    await screen.findByRole("button", { name: `Gửi yêu cầu cho ${name}` });
  }
}
const fill = (region: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(region).getByLabelText(label), { target: { value } });

// --- the days ------------------------------------------------------------------------------------

test("a sent day reads in words, and one mended after it was sent says so", async () => {
  const { care, handler } = careApi();
  care.days[`11 ${MONTH}`] = [
    dayOf(TODAY, {
      log: {
        meal: "some",
        sleep_minutes: 90,
        toilet: "normal",
        mood: "happy",
        note: "Con chơi ngoan",
        at: `${TODAY}T09:00:00Z`,
        by_name: "Cô Mai",
        corrected: true,
      },
    }),
  ];
  await renderApp("/guardian", handler);
  const region = await days();
  await within(region).findByText("Con chơi ngoan");
  for (const text of ["Ăn một ít", "Ngủ 1 giờ 30 phút", "Đi vệ sinh bình thường", "Vui", "Cô Mai"])
    expect(region).toHaveTextContent(text);
  expect(region).toHaveTextContent("Giáo viên đã sửa sau khi gửi. Đây là bản mới nhất.");
});

test("a day with a health note and no log says nothing of a log", async () => {
  const { care, handler } = careApi();
  care.days[`11 ${MONTH}`] = [dayOf(TODAY, { log: null, health_notes: [healthNote()] })];
  await renderApp("/guardian", handler);
  const region = await days();
  expect(await within(region).findByText(/Sốt 38 độ/)).toBeInTheDocument();
  expect(region).not.toHaveTextContent(/chưa gửi|Chưa ghi gì/);
});

test("a health note put right is marked, and the right one names what it is", async () => {
  const { care, handler } = careApi();
  care.days[`11 ${MONTH}`] = [
    dayOf(TODAY, {
      log: null,
      health_notes: [
        healthNote({ corrected: true }),
        healthNote({ id: 71, corrects: 70, text: "Sốt 37,5 độ" }),
      ],
    }),
  ];
  await renderApp("/guardian", handler);
  const region = await days();
  expect((await within(region).findByText(/Sốt 38 độ/)).closest("li")).toHaveTextContent(
    "Đã được sửa lại",
  );
  expect(
    within(region)
      .getByText(/Sốt 37,5 độ/)
      .closest("li"),
  ).toHaveTextContent("Ghi lại cho đúng");
});

test("another child, another month: the days are of the one chosen", async () => {
  const { care, handler } = careApi();
  const before = shiftDay(`${MONTH}-01`, -1);
  care.days[`11 ${MONTH}`] = [dayOf(TODAY)];
  care.days[`11 ${before.slice(0, 7)}`] = [
    dayOf(before, { log: { ...dayOf(before).log!, note: "Tháng trước" } }),
  ];
  await renderApp("/guardian", handler);
  await seeBoth();
  const region = await days();
  await within(region).findByText(/Ăn hết suất/);
  expect(within(region).queryByRole("button", { name: "Tháng sau" })).not.toBeInTheDocument();
  fireEvent.click(within(region).getByRole("button", { name: "Tháng trước" }));
  expect(await within(region).findByText("Tháng trước", { selector: "p" })).toBeInTheDocument();
  await chooseChild("Cún");
  const cun = await days();
  expect(await within(cun).findByText(/Chưa có nhật ký nào/)).toBeInTheDocument();
  expect(cun).not.toHaveTextContent("Ăn hết suất");
  expect(within(cun).queryByRole("button", { name: "Tháng sau" })).not.toBeInTheDocument();
});

test("days that cannot be read are said, not shown as none", async () => {
  const { care, handler } = careApi();
  care.fail = "/days/";
  await renderApp("/guardian", handler);
  expect(
    await within(await days()).findByRole("alert", undefined, { timeout: 9000 }),
  ).toHaveTextContent("Không tải được nhật ký");
  expect(await days()).not.toHaveTextContent("Chưa có nhật ký nào");
}, 12000);

// --- medicine ------------------------------------------------------------------------------------

test("who gave a medicine and when is read; a giving put right says what was wrong", async () => {
  const { care, handler } = careApi();
  const yesterday = shiftDay(TODAY, -1);
  care.medicine[11] = [
    request({
      from_on: yesterday,
      given: [
        giving({ id: 61, on: yesterday, corrects: 60, corrected: true, was_given: false }),
        giving({ id: 62, note: "Con uống hết" }),
      ],
    }),
    request({
      id: 41,
      medicine: "Men tiêu hóa",
      given: [giving({ id: 63, corrects: 59, corrected: true, time: "11:45:00" })],
    }),
  ];
  await renderApp("/guardian", handler);
  const region = await medicine();
  const first = (await within(region).findByText("Siro ho Prospan")).closest("li")!;
  expect(first).toHaveTextContent(`${viDate(TODAY)}: đã cho lúc 11:30, Cô Mai ghi. Con uống hết`);
  expect(first).toHaveTextContent(
    `${viDate(yesterday)}: không cho. Trước đó giáo viên ghi nhầm là đã cho, nay đã sửa. Cô Mai ghi.`,
  );
  const second = within(region).getByText("Men tiêu hóa").closest("li")!;
  expect(second).toHaveTextContent(
    `${viDate(TODAY)}: đã cho lúc 11:45, Cô Mai ghi. Đây là lần ghi đã sửa lại cho đúng.`,
  );
});

test("a request is sent for the child on the screen, once a day, and is then in the list", async () => {
  const { handler, writes } = careApi();
  await renderApp("/guardian", handler);
  await medicine();
  await chooseChild("Cún");
  const region = await medicine();
  expect(region).toHaveTextContent("Mỗi yêu cầu được cho một lần mỗi ngày.");
  fill(region, "Tên thuốc", "Hạ sốt");
  fill(region, "Liều mỗi lần", "1 gói");
  fill(region, "Khi nào cho", "Khi sốt trên 38,5 độ");
  fireEvent.click(within(region).getByRole("button", { name: "Gửi yêu cầu cho Cún" }));
  expect(await within(region).findByText("Hạ sốt")).toBeInTheDocument();
  expect(writes).toEqual([
    {
      path: "/api/portal/children/12/medicine/",
      body: {
        from_on: TODAY,
        to_on: TODAY,
        medicine: "Hạ sốt",
        dose: "1 gói",
        when_to_give: "Khi sốt trên 38,5 độ",
      },
    },
  ]);
  expect(within(region).getByLabelText("Tên thuốc")).toHaveValue("");
});

test("a request typed for one child does not go over to the other", async () => {
  const { handler } = careApi();
  await renderApp("/guardian", handler);
  await seeBoth();
  fill(await medicine(), "Tên thuốc", "Hạ sốt");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("radio", { name: "Cún" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("radio", { name: "Bông" })).toBeChecked();
  expect(within(await medicine()).getByLabelText("Tên thuốc")).toHaveValue("Hạ sốt");
  ask.mockReturnValue(true);
  await chooseChild("Cún");
  expect(screen.getByRole("radio", { name: "Cún" })).toBeChecked();
  expect(within(await medicine()).getByLabelText("Tên thuốc")).toHaveValue("");
  // What was typed is gone with it: going back does not ask.
  await chooseChild("Bông");
  expect(ask).toHaveBeenCalledTimes(2);
});

test("leaving with a request typed and not sent asks first", async () => {
  const { handler } = careApi();
  const { history } = await renderApp("/guardian", handler);
  fill(await medicine(), "Tên thuốc", "Hạ sốt");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("link", { name: "Thông báo" }));
  await waitFor(() => expect(ask).toHaveBeenCalled());
  expect(history.location.pathname).toBe("/guardian");
});

test("while a request goes out its fields are held, and typing the next takes Đã gửi away", async () => {
  const { care, handler } = careApi();
  await renderApp("/guardian", handler);
  const region = await medicine();
  fill(region, "Tên thuốc", "Hạ sốt");
  fill(region, "Liều mỗi lần", "1 gói");
  fill(region, "Khi nào cho", "Khi sốt");
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  care.answer = async () => {
    await answered;
    return { status: 201, body: request() };
  };
  fireEvent.click(within(region).getByRole("button", { name: "Gửi yêu cầu cho Bông" }));
  for (const label of ["Tên thuốc", "Liều mỗi lần", "Khi nào cho", "Từ ngày", "Đến hết ngày"])
    await waitFor(() => expect(within(region).getByLabelText(label)).toBeDisabled());
  answer();
  expect(await within(region).findByRole("status")).toHaveTextContent("Đã gửi.");
  fill(region, "Tên thuốc", "Men");
  expect(within(region).queryByRole("status")).not.toBeInTheDocument();
});

test("a request whose answer was lost shows in the list, and the same words are not sent twice", async () => {
  const { care, handler } = careApi();
  await renderApp("/guardian", handler);
  const region = await medicine();
  fill(region, "Tên thuốc", "Siro ho Prospan");
  fill(region, "Liều mỗi lần", "5 ml");
  fill(region, "Khi nào cho", "Sau bữa trưa");
  care.answer = () => {
    care.medicine[11] = [request()];
    return { status: 502 };
  };
  const send = within(region).getByRole("button", { name: "Gửi yêu cầu cho Bông" });
  fireEvent.click(send);
  expect(await within(region).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(await within(region).findByText("Siro ho Prospan")).toBeInTheDocument();
  care.answer = () => ({
    status: 400,
    body: { constraint: ["medicinerequest_not_sent_twice"] },
  });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  await waitFor(() =>
    expect(within(region).getByRole("alert")).toHaveTextContent(
      "Yêu cầu giống hệt đã có trong những ngày này.",
    ),
  );
});

test("withdrawing asks first, names the medicine, and shows only what the server says", async () => {
  const { care, handler, writes } = careApi();
  care.medicine[11] = [request()];
  await renderApp("/guardian", handler);
  const region = await medicine();
  fireEvent.click(await within(region).findByRole("button", { name: /^Rút yêu cầu/ }));
  const dialog = await screen.findByRole("dialog", { name: "Rút yêu cầu cho Bông?" });
  expect(dialog).toHaveTextContent("Siro ho Prospan");
  care.answer = () => ({ status: 503 });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rút yêu cầu" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(region).not.toHaveTextContent("Đã rút lúc");
  care.answer = undefined;
  const again = within(dialog).getByRole("button", { name: "Rút yêu cầu" });
  await waitFor(() => expect(again).toBeEnabled());
  fireEvent.click(again);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await within(region).findByText(/Đã rút lúc 12:00/)).toBeInTheDocument();
  expect(writes.at(-1)!.path).toBe("/api/portal/children/11/medicine/40/withdraw/");
  expect(within(region).queryByRole("button", { name: /^Rút/ })).not.toBeInTheDocument();
});

test("a request that no longer holds says that it is not given", async () => {
  const { care, handler } = careApi();
  care.medicine[11] = [request({ in_force: false })];
  await renderApp("/guardian", handler);
  expect(
    await within(await medicine()).findByText(
      /Không còn hiệu lực: người gửi không còn là phụ huynh/,
    ),
  ).toBeInTheDocument();
});

test.each([
  ["medicinerequest_at_most_14_days", "Một yêu cầu tối đa 14 ngày."],
  ["medicinerequest_student_in_class", "Trẻ chưa học ở lớp nào vào ngày này."],
  ["medicinerequest_guardian_is_linked", "Bạn không còn là phụ huynh của trẻ"],
])("a refused request (%s) is said in words, the text kept", async (rule, words) => {
  const { care, handler } = careApi();
  await renderApp("/guardian", handler);
  const region = await medicine();
  fill(region, "Tên thuốc", "Hạ sốt");
  fill(region, "Liều mỗi lần", "1 gói");
  fill(region, "Khi nào cho", "Khi sốt");
  care.answer = () => ({ status: 400, body: { constraint: [rule] } });
  fireEvent.click(within(region).getByRole("button", { name: "Gửi yêu cầu cho Bông" }));
  expect(await within(region).findByText(new RegExp(words))).toBeInTheDocument();
  expect(within(region).getByLabelText("Tên thuốc")).toHaveValue("Hạ sốt");
});

test("the refused day has the focus once it can be chosen again", async () => {
  const { care, handler } = careApi();
  await renderApp("/guardian", handler);
  const region = await medicine();
  for (const label of ["Tên thuốc", "Liều mỗi lần", "Khi nào cho"]) fill(region, label, "Hạ sốt");
  care.answer = () => ({
    status: 400,
    body: { constraint: ["medicinerequest_at_most_14_days"] },
  });
  const release = stallReads();
  fireEvent.click(within(region).getByRole("button", { name: "Gửi yêu cầu cho Bông" }));
  const day = within(region).getByLabelText("Đến hết ngày");
  await waitFor(() => expect(day).toBeInvalid());
  await waitFor(() => expect(day).toBeDisabled()); // until the list is read again
  day.blur(); // as a browser does with a field that is disabled
  release();
  await waitFor(() => expect(day).toBeEnabled());
  expect(day).toHaveFocus();
});

test("a child of another Level has neither the days nor the medicine", async () => {
  const { handler } = careApi();
  const { calls } = await renderApp("/guardian", (r) => {
    if (r.url.endsWith("/portal/children/"))
      return { status: 200, body: [{ ...BONG, form: "primary" }] };
    if (r.url.includes("/today/")) return { status: 200, body: { on: TODAY, periods: [] } };
    return handler(r);
  });
  expect(await screen.findByText("Hôm nay không có tiết học nào.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Nhật ký ở lớp" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Nhờ trường cho thuốc" })).not.toBeInTheDocument();
  expect(calls.some((r) => /\/(days|medicine)\//.test(r.url))).toBe(false);
});
