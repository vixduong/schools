import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChildCondition } from "@/api/portal";
import type { Growth } from "@/api/preschool";
import { viDate } from "@/lib/attendance";
import { measured, TODAY } from "./health-record-fixtures";
import { chooseChild, goOffline, ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const BONG = { id: 11, name: "Bông", form: "preschool", class_name: "Mầm", left: false };
const CUN = { id: 12, name: "Cún", form: "preschool", class_name: "Chồi", left: false };
const can = (students: number[]) => ({
  ...ME,
  capabilities: [
    { action: "child_health.propose", scopes: [{ kind: "linked", access: "write", students }] },
  ],
});
const condition = (over: Partial<ChildCondition> = {}): ChildCondition => ({
  id: 20,
  kind: "allergy",
  what: "trứng",
  what_to_do: "",
  from_on: "2026-09-05",
  proposed: false,
  ended_on: null,
  ...over,
});

/** The portal of a Guardian of two children; a test changes `health` behind the page. */
function healthApi(me: unknown = can([11, 12]), preschool = true) {
  const health = {
    conditions: {} as Record<number, ChildCondition[]>,
    growth: {} as Record<number, Growth[]>,
    answer: undefined as (() => Reply | Promise<Reply>) | undefined,
    fail: undefined as number | undefined,
  };
  const writes: { path: string; body: any }[] = [];
  const save = (id: number, body: any) => {
    const created = condition({ ...body, id: 90, proposed: true });
    health.conditions[id] = [created, ...(health.conditions[id] ?? [])];
    return created;
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: me };
    if (path === "/api/auth/logout/") return { status: 204 };
    if (path === "/api/portal/children/")
      return {
        status: 200,
        body: [BONG, CUN].map((c) => (preschool ? c : { ...c, form: "primary" })),
      };
    if (path === "/api/setup/leave-requests/children/") return { status: 200, body: [] };
    if (path === "/api/setup/notices/") return { status: 200, body: [] };
    if (path.endsWith("/today/"))
      return {
        status: 200,
        body: {
          on: TODAY,
          periods: [],
          day_attendance: preschool ? { status: "present", arrived_at: null } : null,
        },
      };
    if (path.endsWith("/days/")) return { status: 200, body: { month: "", days: [] } };
    if (path.endsWith("/medicine/") || path.endsWith("/activities/"))
      return { status: 200, body: [] };
    const id = Number(path.split("/")[4]);
    if (path.endsWith("/health/")) {
      if (health.fail) return { status: health.fail };
      return {
        status: 200,
        body: { conditions: health.conditions[id] ?? [], growth: health.growth[id] ?? [] },
      };
    }
    if (!path.endsWith("/conditions/")) return;
    const body = await r.clone().json();
    writes.push({ path, body });
    if (health.answer) return health.answer();
    return { status: 201, body: save(id, body) };
  };
  return { health, writes, handler, save };
}
const region = () =>
  screen.findByRole("region", { name: "Dị ứng, bệnh và chế độ ăn", hidden: true });
const row = async (text: string) =>
  (await within(await region()).findByText(text)).closest("li") as HTMLElement;
const TELL = "Báo dị ứng, bệnh hoặc chế độ ăn";
const SEND = "Báo cho trường";
const press = (place: HTMLElement, name: string) =>
  fireEvent.click(within(place).getByRole("button", { name }));
const tell = async () => {
  fireEvent.click(await within(await region()).findByRole("button", { name: TELL }));
  return screen.findByRole("dialog");
};
const fill = (dialog: HTMLElement) => {
  fireEvent.click(within(dialog).getByRole("radio", { name: "Dị ứng" }));
  fireEvent.change(within(dialog).getByLabelText("Cụ thể là gì"), { target: { value: "sữa bò" } });
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

test("the family reads what the School has, what is not confirmed yet and what is over", async () => {
  const { health, handler } = healthApi();
  health.conditions[11] = [
    condition({ what_to_do: "Gọi 115" }),
    condition({ id: 21, what: "sữa bò", proposed: true }),
    condition({ id: 22, what: "tôm", ended_on: "2026-11-02" }),
  ];
  await renderApp("/guardian?part=health", handler);
  expect(await row("Dị ứng: trứng")).toHaveTextContent("Gọi 115");
  expect(await row("Dị ứng: trứng")).not.toHaveTextContent("chưa xác nhận");
  expect(await row("Dị ứng: sữa bò")).toHaveTextContent("Phụ huynh báo, chưa xác nhận");
  expect(await row("Dị ứng: tôm")).toHaveTextContent("Hết hiệu lực từ 02/11/2026");
  for (const name of [/^Sửa/, /^Kết thúc/, /^Xác nhận/])
    expect(within(await region()).queryByRole("button", { name })).not.toBeInTheDocument();
});

test("what a Guardian says goes for the child on the screen, and is shown as not confirmed", async () => {
  const { handler, writes } = healthApi();
  await renderApp("/guardian?part=health", handler);
  await region();
  await chooseChild("Cún");
  await screen.findByRole("heading", { level: 1, name: "Cún" });
  const dialog = await tell();
  expect(dialog).toHaveAccessibleName("Báo cho trường về Cún");
  fill(dialog);
  press(dialog, SEND);
  await closed();
  expect(writes).toEqual([
    {
      path: "/api/portal/children/12/conditions/",
      body: { kind: "allergy", what: "sữa bò", what_to_do: "", from_on: TODAY },
    },
  ]);
  expect(await row("Dị ứng: sữa bò")).toHaveTextContent("chưa xác nhận");
});

test("one whose answer was lost is looked for, and not told twice", async () => {
  const { handler, writes, health, save } = healthApi();
  await renderApp("/guardian?part=health", handler);
  const dialog = await tell();
  fill(dialog);
  health.answer = () => {
    save(11, writes[0]!.body);
    return { status: 502 };
  };
  press(dialog, SEND);
  await closed();
  expect(await row("Dị ứng: sữa bò")).toBeInTheDocument();
  expect(writes).toHaveLength(1);
});

test("one the School did not get is not shown as told", async () => {
  const { handler, health } = healthApi();
  await renderApp("/guardian?part=health", handler);
  const dialog = await tell();
  fill(dialog);
  health.answer = () => ({
    status: 400,
    body: { constraint: ["healthcondition_guardian_is_linked"] },
  });
  press(dialog, SEND);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Bạn không còn là phụ huynh của trẻ này",
  );
  expect(await region()).toHaveTextContent("Chưa ghi gì");
});

test("a record that cannot be read is not said to be empty; an old one says so", async () => {
  const { health, handler } = healthApi();
  health.fail = 500;
  const { queryClient } = await renderApp("/guardian?part=health", handler);
  expect(await screen.findByText(/Không tải được hồ sơ sức khỏe/)).toHaveAttribute("role", "alert");
  expect(screen.queryByText(/Chưa ghi gì/)).not.toBeInTheDocument();
  health.fail = undefined;
  health.conditions[11] = [condition()];
  await queryClient.invalidateQueries();
  await row("Dị ứng: trứng");
  goOffline();
  void queryClient.invalidateQueries();
  await waitFor(async () =>
    expect(within(await region()).getByRole("alert", { hidden: true })).toHaveTextContent(
      "có thể đã cũ",
    ),
  );
});

test("growth is shown with its units, a measurement taken back too, and nothing to change", async () => {
  const { health, handler } = healthApi();
  health.growth[11] = [
    measured({ id: 48, on: "2026-09-10", height_cm: "88.0", weight_kg: "13.0" }),
    measured({ id: 49, on: "2026-10-10", height_cm: null, weight_kg: null, corrected: true }),
    measured(),
  ];
  await renderApp("/guardian?part=health", handler);
  const growth = await screen.findByRole("region", { name: "Chiều cao và cân nặng" });
  expect(within(growth).getByRole("row", { name: /10\/09\/2026/ })).toHaveTextContent("88,013,0");
  expect(within(growth).getByRole("row", { name: /10\/10\/2026/ })).toHaveTextContent(
    "Đã bỏ số đo",
  );
  expect(within(growth).getByRole("row", { name: new RegExp(viDate(TODAY)) })).toHaveTextContent(
    "95,014,2",
  );
  expect(within(growth).getAllByRole("img")).toHaveLength(2);
  expect(within(growth).queryByRole("button")).not.toBeInTheDocument();
});

test("the family is told when the class sees it, and to call when that is too late", async () => {
  const { health, handler } = healthApi();
  health.conditions[11] = [condition({ proposed: true })];
  await renderApp("/guardian?part=health", handler);
  const when =
    "Lớp thấy cạnh tên trẻ khi mở hoặc đọc lại trang. Nếu trẻ sắp ăn hoặc uống thuốc, gọi ngay cho giáo viên.";
  // Said once in the section: teachers read the same row on their page.
  expect(await row("Dị ứng: trứng")).not.toHaveTextContent(/gọi ngay/);
  expect(await within(await region()).findByText(/nhờ giáo viên của lớp/)).toHaveTextContent(when);
  expect(await tell()).toHaveAccessibleDescription(expect.stringContaining(when));
  expect(document.body).not.toHaveTextContent(/thấy ngay/);
});

test("when the day cannot be read, the child is a Preschool child all the same", async () => {
  const { health, handler } = healthApi();
  health.conditions[11] = [condition()];
  await renderApp("/guardian?part=health", (r) =>
    r.url.endsWith("/children/11/today/") ? { status: 500 } : handler(r),
  );
  expect(await row("Dị ứng: trứng")).toBeInTheDocument();
});

test("one who may not tell for a child is given no button", async () => {
  const { handler } = healthApi(can([12]));
  await renderApp("/guardian?part=health", handler);
  await within(await region()).findByText(/Chưa ghi gì/);
  expect(screen.queryByRole("button", { name: TELL })).not.toBeInTheDocument();
});

test("a child of another Level has no health record here, and none is asked for", async () => {
  const { handler } = healthApi(undefined, false);
  const { calls } = await renderApp("/guardian?part=health", handler);
  await screen.findByRole("heading", { level: 1, name: "Bông" });
  await waitFor(() => expect(calls.some((r) => r.url.endsWith("/today/"))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.some((r) => r.url.includes("/health/"))).toBe(false);
});

test("words typed ask before they go, and none are left after signing out", async () => {
  const { health, handler } = healthApi();
  health.conditions[11] = [condition()];
  const { history } = await renderApp("/guardian?part=health", handler);
  const dialog = await tell();
  fill(dialog);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  press(dialog, "Đóng");
  expect(ask).toHaveBeenCalledTimes(1);
  expect(dialog).toBeInTheDocument();
  expect(JSON.stringify(localStorage)).not.toContain("sữa bò");
  ask.mockReturnValue(true);
  press(dialog, "Đóng");
  await closed();
  fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
  await waitFor(() => expect(history.location.pathname).toBe("/login"));
  await waitFor(() => expect(document.body).not.toHaveTextContent("trứng"));
});
