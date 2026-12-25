import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { MenuMeal } from "@/api/preschool";
import { mondayOf, shiftDay, viDate } from "@/lib/attendance";
import { menuDay } from "@/lib/menu";
import { TODAY } from "./class-day-fixtures";
import { goOffline, ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MONDAY = mondayOf(TODAY);
const NEXT = shiftDay(MONDAY, 7);
const BOARD = {
  ...ME,
  role_assignments: [{ id: 9, role: "principal_board", level_kind: null }],
  capabilities: ["school.configure", "menu.write"].map((action) => ({
    action,
    scopes: [{ kind: "school", access: "write" }],
  })),
};
/** Every homeroom teacher has the right to read by the matrix; only a Preschool one is let in. */
const teacher = (level_kind: string) => ({
  ...ME,
  role_assignments: [{ id: 5, role: "homeroom_teacher", school_class: 5, level_kind }],
  capabilities: [
    {
      action: "menu.write",
      scopes: [{ kind: "homeroom_class", access: "read", school_classes: [5] }],
    },
  ],
});
const meal = (on: string, text: string, which: MenuMeal["meal"] = "lunch"): MenuMeal => ({
  on,
  meal: which,
  text,
});

/** What is sent: the meal and the text it was written over. */
const over = (expected: string, one: MenuMeal) => ({ ...one, expected });

/** The menu held as the server would: a test changes `held` behind the page. */
function menuApi(me: unknown = BOARD, meals: MenuMeal[] = []) {
  const held = {
    meals,
    answer: undefined as
      | ((r: Request) => Reply | undefined | Promise<Reply | undefined>)
      | undefined,
  };
  const writes: { week: string | null; body: { meals: ReturnType<typeof over>[] } }[] = [];
  const save = (sent: MenuMeal[]) => {
    const kept = held.meals.filter((a) => !sent.some((b) => a.on === b.on && a.meal === b.meal));
    held.meals = [...kept, ...sent.filter((one) => one.text)];
  };
  const handler = async (r: Request): Promise<Reply | undefined> => {
    const { pathname: path, searchParams } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: me };
    if (path !== "/api/preschool/menu/") return;
    const week = searchParams.get("week");
    if (r.method === "PUT") writes.push({ week, body: await r.clone().json() });
    const reply = await held.answer?.(r);
    if (reply) return reply;
    if (r.method === "PUT") {
      const sent = writes.at(-1)!.body.meals;
      const stale = sent.flatMap(({ on, meal: which, text, expected }, place) => {
        const now = held.meals.find((one) => one.on === on && one.meal === which)?.text ?? "";
        return now === expected || now === text
          ? []
          : [[place, { expected: ["changed_meanwhile"] }]];
      });
      if (stale.length) return { status: 400, body: { meals: Object.fromEntries(stale) } };
      save(sent.map((one) => meal(one.on, one.text, one.meal)));
    }
    const from_on = week!;
    const to_on = shiftDay(from_on, 6);
    return {
      status: 200,
      body: {
        from_on,
        to_on,
        meals: held.meals.filter((one) => from_on <= one.on && one.on <= to_on),
        can_write: me === BOARD,
      },
    };
  };
  return { held, writes, handler, save };
}
const day = (on: string) => screen.findByRole("group", { name: menuDay(on) });
const field = async (on: string, label = "Bữa trưa") => within(await day(on)).getByLabelText(label);
const type = async (on: string, value: string, label?: string) =>
  fireEvent.change(await field(on, label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("the board finds the page under Thiết lập and saves only the meals it changed", async () => {
  const { handler, writes } = menuApi(BOARD, [
    meal(MONDAY, "Cháo gà"),
    meal(shiftDay(MONDAY, 1), "Bún bò"),
  ]);
  await renderApp("/setup", handler);
  expect(await screen.findByRole("link", { name: "Thực đơn" })).toHaveAttribute(
    "href",
    "/setup/menu",
  );
  cleanup();
  await renderApp("/setup/menu", handler);
  expect(await field(MONDAY)).toHaveValue("Cháo gà");
  expect(screen.getByText(/không được đối chiếu với dị ứng/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Lưu thực đơn" })).toBeDisabled();
  await type(MONDAY, "Cháo tôm ");
  await type(MONDAY, "Sữa", "Bữa sáng");
  await type(shiftDay(MONDAY, 1), "");
  await type(shiftDay(MONDAY, 6), "  "); // no change
  press("Lưu thực đơn");
  expect(await screen.findByText(/^Đã lưu lúc/)).toBeInTheDocument();
  expect(writes).toEqual([
    {
      week: MONDAY,
      body: {
        meals: [
          over("", meal(MONDAY, "Sữa", "breakfast")),
          over("Cháo gà", meal(MONDAY, "Cháo tôm")),
          over("Bún bò", meal(shiftDay(MONDAY, 1), "")),
        ],
      },
    },
  ]);
  expect(await field(MONDAY)).toHaveValue("Cháo tôm");
});

test("the week is in the address, and what is typed for one is not shown or saved for another", async () => {
  const { handler, writes } = menuApi(BOARD, [meal(MONDAY, "Cháo gà"), meal(NEXT, "Bún bò")]);
  const { history } = await renderApp("/setup/menu", handler);
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  await type(MONDAY, "Cháo tôm");
  fireEvent.click(screen.getByRole("link", { name: "Tuần sau" }));
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(await field(MONDAY)).toHaveValue("Cháo tôm");
  ask.mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "Tuần sau" }));
  expect(await field(NEXT)).toHaveValue("Bún bò");
  expect(history.location.search).toBe(`?week=${NEXT}`);
  expect(
    screen.getByText(`Tuần sau, ${viDate(NEXT)} – ${viDate(shiftDay(NEXT, 6))}`),
  ).toBeVisible();
  expect(screen.queryByDisplayValue(/Cháo/)).not.toBeInTheDocument();
  await type(NEXT, "Phở");
  press("Lưu thực đơn");
  await screen.findByText(/^Đã lưu lúc/);
  expect(writes).toEqual([{ week: NEXT, body: { meals: [over("Bún bò", meal(NEXT, "Phở"))] } }]);
});

test("a day of the week in the address opens its week; no date opens this one", async () => {
  const { handler } = menuApi(BOARD, [meal(NEXT, "Bún bò")]);
  await renderApp(`/setup/menu?week=${shiftDay(NEXT, 3)}`, handler);
  expect(await field(NEXT)).toHaveValue("Bún bò");
  cleanup();
  await renderApp("/setup/menu?week=2026-13-45", handler);
  expect(await field(MONDAY)).toHaveValue("");
});

test("a meal a colleague wrote meanwhile is not saved over: the save is refused, and asked", async () => {
  const { handler, writes, held } = menuApi(BOARD, [meal(MONDAY, "Cháo gà")]);
  await renderApp("/setup/menu", handler);
  await type(MONDAY, "Cháo tôm");
  await type(MONDAY, "Sữa", "Bữa sáng");
  held.meals = [meal(MONDAY, "Cháo cá"), meal(MONDAY, "Chè", "snack")];
  press("Lưu thực đơn");
  const monday = await day(MONDAY);
  expect(await within(monday).findByText("Người khác đã ghi: Cháo cá")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Chưa lưu: người khác vừa ghi thực đơn");
  expect(held.meals).toContainEqual(meal(MONDAY, "Cháo cá"));
  expect(writes).toHaveLength(1);
  expect(await field(MONDAY)).toHaveValue("Cháo tôm"); // what was typed is still there
  expect(await field(MONDAY, "Bữa phụ")).toHaveValue("Chè");
  press("Lưu thực đơn"); // not before it is chosen
  expect(writes).toHaveLength(1);
  press(`Dùng bản đang có, Bữa trưa ${menuDay(MONDAY)}`);
  expect(await field(MONDAY)).toHaveValue("Cháo cá");
  press("Lưu thực đơn");
  await screen.findByText(/^Đã lưu lúc/);
  expect(writes.at(-1)!.body.meals).toEqual([over("", meal(MONDAY, "Sữa", "breakfast"))]);
  expect(held.meals).toContainEqual(meal(MONDAY, "Chè", "snack"));
});

test("one's own words can be kept over a colleague's, once seen", async () => {
  const { handler, writes, held } = menuApi(BOARD, [meal(MONDAY, "Cháo gà")]);
  await renderApp("/setup/menu", handler);
  await type(MONDAY, "Cháo tôm");
  held.meals = [];
  press("Lưu thực đơn");
  expect(await screen.findByText("Người khác đã bỏ món của bữa này.")).toBeInTheDocument();
  press(`Giữ của tôi, Bữa trưa ${menuDay(MONDAY)}`);
  press("Lưu thực đơn");
  await screen.findByText(/^Đã lưu lúc/);
  expect(writes.map((w) => w.body.meals)).toEqual([
    [over("Cháo gà", meal(MONDAY, "Cháo tôm"))],
    [over("", meal(MONDAY, "Cháo tôm"))],
  ]);
});

test("a save whose answer was lost is looked for, and is not sent twice", async () => {
  const { handler, writes, held, save } = menuApi();
  await renderApp("/setup/menu", handler);
  await type(MONDAY, "Cháo tôm");
  held.answer = (r) => {
    if (r.method !== "PUT") return undefined;
    save(writes.at(-1)!.body.meals);
    throw new TypeError("Failed to fetch");
  };
  press("Lưu thực đơn");
  await waitFor(async () => expect(await field(MONDAY)).toBeEnabled());
  await waitFor(() => expect(screen.getByRole("button", { name: "Lưu thực đơn" })).toBeDisabled());
  expect(writes).toHaveLength(1);
  expect(await field(MONDAY)).toHaveValue("Cháo tôm");
});

test("without a connection nothing is saved, it says so, and what is typed stays", async () => {
  const { handler } = menuApi();
  await renderApp("/setup/menu", handler);
  await type(MONDAY, "Cháo tôm");
  goOffline();
  press("Lưu thực đơn");
  expect(await screen.findByText(/Không kết nối được máy chủ/)).toBeInTheDocument();
  expect(await field(MONDAY)).toHaveValue("Cháo tôm");
  expect(screen.queryByText(/^Đã lưu lúc/)).not.toBeInTheDocument();
});

test("a menu that cannot be read is not an empty one to fill in", async () => {
  const { handler, held } = menuApi();
  held.answer = () => ({ status: 500 });
  await renderApp("/setup/menu", handler);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không tải được thực đơn.");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByText(/chưa ghi thực đơn/)).not.toBeInTheDocument();
});

test("a Preschool teacher reads the menu from the first page, and changes nothing", async () => {
  const { handler } = menuApi(teacher("preschool"), [meal(MONDAY, "Cháo gà")]);
  await renderApp("/", handler);
  expect(await screen.findByRole("link", { name: "Thực đơn mầm non" })).toHaveAttribute(
    "href",
    "/setup/menu",
  );
  cleanup();
  await renderApp("/setup/menu", handler);
  expect(await screen.findByText("Cháo gà")).toBeInTheDocument();
  expect(screen.getByText(/không được đối chiếu với dị ứng/)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Lưu thực đơn" })).not.toBeInTheDocument();
});

test("a teacher of another Level is offered no menu, and none is asked for", async () => {
  const { handler } = menuApi(teacher("primary"));
  await renderApp("/", handler);
  await screen.findByRole("link", { name: "Chuyên cần lớp chủ nhiệm" });
  expect(screen.queryByRole("link", { name: /Thực đơn/ })).not.toBeInTheDocument();
  cleanup();
  await renderApp("/setup", handler);
  await screen.findByText("Bạn không có quyền xem phần thiết lập của trường.");
  cleanup();
  const { calls } = await renderApp("/setup/menu", handler);
  expect(await screen.findByText("Bạn không có quyền xem thực đơn.")).toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/menu/"))).toBe(false);
});
