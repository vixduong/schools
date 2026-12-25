import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ME, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const right = (action: string) => ({ action, scopes: [{ kind: "school", access: "write" }] });
function setting(actions: string[], uses_marks = false) {
  const held = { uses_marks, lost: false, fail: false };
  const writes: unknown[] = [];
  const handler = async (r: Request) => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/")
      return { status: 200, body: { ...ME, capabilities: actions.map(right) } };
    if (path !== "/api/preschool/settings/") return;
    if (r.method === "GET")
      return held.fail ? { status: 500 } : { status: 200, body: { uses_marks: held.uses_marks } };
    const body = await r.clone().json();
    writes.push(body);
    if (held.lost) throw new TypeError("Failed to fetch");
    held.uses_marks = body.uses_marks;
    return { status: 200, body };
  };
  return { held, writes, handler };
}
const PAGE = "/setup/observation";
const box = () => screen.findByRole("checkbox", { name: "Dùng đánh dấu trong đánh giá giai đoạn" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Lưu" }));

test("the principal board turns marks on, only by saving", async () => {
  const { handler, writes } = setting(["school.configure", "observation.set_marks"]);
  await renderApp("/setup", handler);
  const link = await screen.findByRole("link", { name: "Đánh giá mầm non" });
  expect(link).toHaveAttribute("href", PAGE);
  cleanup();
  await renderApp(PAGE, handler);
  expect(await box()).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Lưu" })).toBeDisabled();
  fireEvent.click(await box());
  expect(writes).toHaveLength(0);
  save();
  expect(await screen.findByText("Đã lưu. Trường đang dùng đánh dấu.")).toBeInTheDocument();
  expect(writes).toEqual([{ uses_marks: true }]);
});

test("a read from before the save does not bring the old setting back", async () => {
  const { handler } = setting(["observation.set_marks"]);
  let answer: (() => void) | undefined;
  let slow = false;
  const { queryClient } = await renderApp(PAGE, (r) => {
    if (!slow || r.method !== "GET" || !r.url.includes("/preschool/settings/")) return handler(r);
    return new Promise((resolve) => {
      answer = () => resolve({ status: 200, body: { uses_marks: false } });
    });
  });
  fireEvent.click(await box());
  slow = true;
  void queryClient.invalidateQueries({ queryKey: ["preschool", "settings"] });
  await waitFor(() => expect(answer).toBeDefined());
  save();
  await screen.findByText("Đã lưu. Trường đang dùng đánh dấu.");
  answer!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await box()).toBeChecked();
});

test("a save that failed says so, and does not say what the School uses", async () => {
  const { handler, held } = setting(["observation.set_marks"], true);
  await renderApp(PAGE, handler);
  fireEvent.click(await box());
  held.lost = true;
  save();
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(screen.queryByText(/^Đã lưu/)).not.toBeInTheDocument();
});

test("a setting that cannot be read is not shown as off", async () => {
  const { handler, held } = setting(["observation.set_marks"], true);
  held.fail = true;
  await renderApp(PAGE, handler);
  expect(await screen.findByRole("alert")).toHaveTextContent("Không tải được thiết lập");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

test("who does not set marks is offered neither the page nor its link", async () => {
  const { handler } = setting(["school.configure"]);
  await renderApp("/setup", handler);
  const list = await screen.findByRole("list", { name: "Các trang thiết lập" });
  expect(within(list).queryByRole("link", { name: "Đánh giá mầm non" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("checkbox")).not.toBeInTheDocument());
});

test("the page asks nothing of who may not set marks", async () => {
  const { handler } = setting(["school.configure"]);
  const { calls } = await renderApp(PAGE, handler);
  expect(await screen.findByText("Bạn không có quyền xem thiết lập này.")).toBeInTheDocument();
  expect(calls.some((r) => r.url.includes("/preschool/settings/"))).toBe(false);
});
