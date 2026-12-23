import { fireEvent, screen, waitFor } from "@testing-library/react";
import { ME, type Reply, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ADMIN = (access: string) => ({
  ...ME,
  capabilities: [{ action: "school.configure", scopes: [{ kind: "school", access }] }],
});
const SUBJECT = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  code: name,
  subject_group: null,
  ministry_code: null,
  assessment: "scored",
  primary_code: null,
  is_active: true,
  ...over,
});

function subjectsApi(
  patches: Request[],
  patch: Reply = { status: 200, body: {} },
  access = "write",
  subjects = [
    SUBJECT(1, "Toán", { primary_code: "maths" }),
    SUBJECT(2, "Tiếng Việt"),
    SUBJECT(3, "Cũ", { is_active: false }),
  ],
) {
  return (r: Request): Reply | undefined => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: ADMIN(access) };
    if (pathname === "/api/setup/subjects/") return { status: 200, body: subjects };
    if (pathname.startsWith("/api/setup/subjects/") && r.method === "PATCH") {
      patches.push(r.clone());
      return patch;
    }
  };
}

const select = (name: string) =>
  screen.findByRole("combobox", { name: `Môn học tiểu học của ${name}` });
const save = (name: string) =>
  screen.getByRole("button", { name: `Lưu môn học tiểu học của ${name}` });

test("the active subjects are listed, and a code is saved or cleared by its Vietnamese name", async () => {
  const patches: Request[] = [];
  await renderApp("/setup/subjects", subjectsApi(patches));
  expect(await select("Toán")).toHaveValue("maths");
  expect(screen.queryByText("Cũ")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Thiết lập" })).toBeInTheDocument();
  expect(save("Tiếng Việt")).toBeDisabled();
  expect(screen.getAllByRole("option", { name: "Tiếng Việt" })).toHaveLength(2);
  expect(screen.getAllByRole("option", { name: "Môn khác" })).toHaveLength(2);
  fireEvent.change(await select("Tiếng Việt"), { target: { value: "vietnamese" } });
  fireEvent.click(save("Tiếng Việt"));
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(new URL(patches[0]?.url ?? "").pathname).toBe("/api/setup/subjects/2/");
  expect(await patches[0]?.json()).toEqual({ primary_code: "vietnamese" });
  fireEvent.change(await select("Toán"), { target: { value: "" } });
  fireEvent.click(save("Toán"));
  await waitFor(() => expect(patches).toHaveLength(2));
  expect(await patches[1]?.json()).toEqual({ primary_code: null });
});

test.each([
  ["subject_primary_code_frozen_by_gradebooks", "Môn đã có sổ điểm tiểu học nên không đổi được."],
  ["subject_active_primary_code_key", "Một môn khác của trường đã chọn môn tiểu học này."],
])("a refused save says why (%s)", async (constraint, words) => {
  await renderApp(
    "/setup/subjects",
    subjectsApi([], { status: 400, body: { constraint: [constraint] } }),
  );
  fireEvent.change(await select("Tiếng Việt"), { target: { value: "vietnamese" } });
  fireEvent.click(save("Tiếng Việt"));
  expect(await screen.findByText(words)).toBeInTheDocument();
  const field = await select("Tiếng Việt");
  expect(field).toHaveValue("vietnamese");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription(words);
  await waitFor(() => expect(field).toHaveFocus());
});

test("a server failure is no verdict on the pick: said, and the field is not marked", async () => {
  await renderApp("/setup/subjects", subjectsApi([], { status: 500 }));
  fireEvent.change(await select("Tiếng Việt"), { target: { value: "vietnamese" } });
  fireEvent.click(save("Tiếng Việt"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Không kết nối được máy chủ.");
  expect(await select("Tiếng Việt")).not.toHaveAttribute("aria-invalid");
});

test("the saved code shows when the list cannot be loaded again", async () => {
  const patches: Request[] = [];
  const saved = SUBJECT(2, "Tiếng Việt", { primary_code: "vietnamese" });
  const api = subjectsApi(patches, { status: 200, body: saved });
  const { queryClient, calls } = await renderApp("/setup/subjects", (r) =>
    patches.length && r.method === "GET" && new URL(r.url).pathname === "/api/setup/subjects/"
      ? { status: 500 }
      : api(r),
  );
  queryClient.setDefaultOptions({ queries: { retry: false } });
  fireEvent.change(await select("Tiếng Việt"), { target: { value: "vietnamese" } });
  fireEvent.click(save("Tiếng Việt"));
  expect(await screen.findByText("Đã lưu")).toBeInTheDocument();
  expect(calls.filter((r) => r.url.endsWith("/api/setup/subjects/"))).toHaveLength(2);
  expect(await select("Tiếng Việt")).toHaveValue("vietnamese");
});

test("the principal board sees the codes read only", async () => {
  await renderApp("/setup/subjects", subjectsApi([], undefined, "read"));
  expect(await select("Toán")).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Lưu môn học/ })).not.toBeInTheDocument();
});

test("a School with no subject says so", async () => {
  await renderApp("/setup/subjects", subjectsApi([], undefined, "write", []));
  expect(await screen.findByText("Chưa có môn học nào.")).toBeInTheDocument();
});
