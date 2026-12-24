import { fireEvent, screen, within } from "@testing-library/react";
import { ME, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
});

const member = (access?: "read" | "write") => ({
  ...ME,
  capabilities: access
    ? [{ action: "school.configure", scopes: [{ kind: "school", access }] }]
    : [],
});

const open = (path: string, access?: "read" | "write") =>
  renderApp(path, (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === "/api/auth/me/") return { status: 200, body: member(access) };
    if (pathname === "/api/setup/subjects/") return { status: 200, body: [] };
  });

const PAGES = [
  ["Môn học", "/setup/subjects"],
  ["Số tiết các môn", "/setup/subject-loads"],
  ["Xếp loại nội bộ", "/setup/rating-schemes"],
  ["Phụ huynh đón trẻ", "/setup/guardians"],
];

test.each(["write", "read"] as const)(
  "Thiết lập lists the setup pages for a member with %s access",
  async (access) => {
    await open("/setup", access);
    const list = await screen.findByRole("list", { name: "Các trang thiết lập" });
    expect(
      within(list)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual(PAGES);
    expect(within(list).getAllByRole("listitem")).toHaveLength(PAGES.length);
  },
);

test("the header has one entry for them, marked on each of their pages", async () => {
  const { history } = await open("/setup/subjects", "write");
  const nav = await screen.findByRole("navigation", { name: "Chính" });
  for (const [name] of PAGES)
    expect(within(nav).queryByRole("link", { name })).not.toBeInTheDocument();
  const entry = within(nav).getByRole("link", { name: "Thiết lập" });
  expect(entry).toHaveAttribute("data-status", "active");
  fireEvent.click(entry);
  await screen.findByRole("list", { name: "Các trang thiết lập" });
  expect(history.location.pathname).toBe("/setup");
});

test("a member who may open none of them has no entry and no list", async () => {
  await open("/setup");
  expect(
    await screen.findByText("Bạn không có quyền xem phần thiết lập của trường."),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Thiết lập" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Môn học" })).not.toBeInTheDocument();
});
