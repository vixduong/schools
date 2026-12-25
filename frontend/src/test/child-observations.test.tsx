import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { components } from "@/api/schema";
import { shiftDay, viDate } from "@/lib/attendance";
import { TODAY } from "./class-day-fixtures";
import { chooseChild, goOffline, ME, renderApp } from "./render-app";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

type Answer = components["schemas"]["ChildObservations"];
type Shown = Pick<Answer, "notes" | "stages">;
const NONE: Shown = { notes: [], stages: [] };
const answerOf = (shown: Shown): Answer => ({
  year: 1,
  years: [{ id: 1, name: "2026" }],
  ...shown,
});
const noteOf = (text: string, over: Partial<Shown["notes"][number]> = {}) => ({
  on: TODAY,
  domains: ["language" as const, "social" as const],
  text,
  by_name: "Cô Mai",
  ...over,
});
const stageOf = (name: string, over: Partial<Shown["stages"][number]> = {}) => ({
  kind: "theme" as const,
  name,
  from_on: shiftDay(TODAY, -20),
  to_on: TODAY,
  assessments: [
    { domain: "language" as const, text: `Nói rõ, ${name}`, mark: null, by_name: "Cô Mai" },
  ],
  ...over,
});

/** The portal of a Guardian of two Preschool children and one in Primary. */
function portal(shown: Record<number, Shown>) {
  const held = { shown, fail: false };
  const handler = (r: Request) => {
    const { pathname: path } = new URL(r.url);
    if (path === "/api/auth/me/") return { status: 200, body: ME };
    if (path === "/api/portal/children/")
      return {
        status: 200,
        body: [
          { id: 11, name: "Bông", form: "preschool", class_name: "Mầm", left: false },
          { id: 12, name: "Cún", form: "preschool", class_name: "Chồi", left: false },
          { id: 13, name: "Tí", form: "primary", class_name: "2A", left: false },
        ],
      };
    const id = Number(path.split("/")[4]);
    if (path.endsWith("/today/")) {
      const day_attendance = id === 13 ? null : { status: "present", arrived_at: null };
      return { status: 200, body: { on: TODAY, periods: [], day_attendance } };
    }
    if (path.endsWith("/attendance/")) {
      const days = [{ on: TODAY, status: "present", arrived_at: null }];
      return { status: 200, body: { year: 1, years: [], days } };
    }
    if (path.endsWith("/observations/"))
      return held.fail ? { status: 500 } : { status: 200, body: answerOf(held.shown[id] ?? NONE) };
  };
  return { held, handler };
}
const block = () => screen.findByRole("region", { name: "Quan sát và đánh giá" });

test("a Guardian reads the notes marked for them and the released stages, in words", async () => {
  const { handler } = portal({
    11: {
      notes: [noteOf("Kể lại chuyện")],
      stages: [
        stageOf("Chủ đề Gia đình", {
          assessments: [
            { domain: "physical", text: "", mark: "developing", by_name: "Cô Mai" },
            { domain: "language", text: "Nói rõ câu", mark: "reached", by_name: "Cô Lan" },
          ],
        }),
      ],
    },
  });
  await renderApp("/guardian?part=observations", handler);
  const region = await block();
  await within(region).findByText("Kể lại chuyện");
  for (const text of [
    "Ngôn ngữ, Tình cảm và kỹ năng xã hội",
    viDate(TODAY),
    "Chủ đề Gia đình",
    "Đang phát triển",
    "Đã đạt",
    "Nói rõ câu",
    "Cô Lan",
  ])
    expect(region).toHaveTextContent(text);
  // What has no text is not named, and no mark or stage is said to be missing.
  expect(region).not.toHaveTextContent(/Nhận thức|Thẩm mĩ|Chưa|công bố|trong trường/);
});

test("one child's notes and stages are not shown for another", async () => {
  const { handler } = portal({
    11: { notes: [noteOf("Của Bông")], stages: [stageOf("Chủ đề của Bông")] },
    12: { notes: [], stages: [stageOf("Chủ đề của Cún")] },
  });
  const { queryClient } = await renderApp("/guardian?part=observations", handler);
  await within(await block()).findByText("Của Bông");
  await chooseChild("Cún");
  // At once too, before the other child's are read.
  expect(await block()).not.toHaveTextContent("Bông");
  await within(await block()).findByText("Chủ đề của Cún");
  expect(await block()).not.toHaveTextContent("Bông");
  // Not kept for later either: by then a stage may have been withdrawn.
  await waitFor(() =>
    expect(queryClient.getQueryData(["portal", "observations", 11, undefined])).toBeUndefined(),
  );
  await chooseChild("Bông");
  await within(await block()).findByText("Chủ đề của Bông");
  expect(await block()).not.toHaveTextContent("Cún");
});

test("with nothing to read, nothing says that there is more", async () => {
  const { handler } = portal({});
  await renderApp("/guardian?part=observations", handler);
  const region = await block();
  expect(await within(region).findByText("Chưa có quan sát hay đánh giá nào.")).toBeInTheDocument();
  expect(region).not.toHaveTextContent(/công bố|thu hồi|chờ|giai đoạn/i);
});

test("a stage withdrawn since does not stay on the page when it cannot be read again", async () => {
  const { handler, held } = portal({ 11: { notes: [], stages: [stageOf("Chủ đề Gia đình")] } });
  const { queryClient } = await renderApp("/guardian?part=observations", handler);
  await within(await block()).findByText("Chủ đề Gia đình");
  held.fail = true;
  await queryClient.invalidateQueries({ queryKey: ["portal", "observations"] });
  expect(await within(await block()).findByRole("alert")).toHaveTextContent(
    "Không tải được quan sát và đánh giá.",
  );
  expect(await block()).not.toHaveTextContent("Chủ đề Gia đình");
  held.fail = false;
  held.shown = {};
  await queryClient.invalidateQueries({ queryKey: ["portal", "observations"] });
  expect(
    await within(await block()).findByText("Chưa có quan sát hay đánh giá nào."),
  ).toBeInTheDocument();
});

test("without a connection a stage that may be withdrawn does not stay either", async () => {
  const { handler } = portal({ 11: { notes: [], stages: [stageOf("Chủ đề Gia đình")] } });
  const { queryClient } = await renderApp("/guardian?part=observations", handler);
  await within(await block()).findByText("Chủ đề Gia đình");
  act(() => {
    goOffline();
    void queryClient.invalidateQueries({ queryKey: ["portal", "observations"] });
  });
  expect(await within(await block()).findByRole("alert")).toHaveTextContent("Không tải được");
  expect(await block()).not.toHaveTextContent(/Chủ đề Gia đình|Đang tải|Chưa có/);
});

test("the latest are shown first, and the rest on a press", async () => {
  const { handler } = portal({
    11: {
      notes: ["Một", "Hai", "Ba", "Bốn"].map((text) => noteOf(text)),
      stages: ["Tháng 12", "Tháng 11"].map((name) => stageOf(name)),
    },
  });
  await renderApp("/guardian?part=observations", handler);
  const region = await block();
  await within(region).findByText("Ba");
  expect(within(region).queryByText("Bốn")).not.toBeInTheDocument();
  expect(within(region).queryByText("Tháng 11")).not.toBeInTheDocument();
  fireEvent.click(within(region).getByRole("button", { name: "Xem thêm 1 quan sát" }));
  fireEvent.click(within(region).getByRole("button", { name: "Xem thêm 1 giai đoạn" }));
  expect(within(region).getByText("Bốn")).toBeInTheDocument();
  expect(within(region).getByText("Tháng 11")).toBeInTheDocument();
  // The button is gone: the focus is on the first of what it showed.
  expect(within(region).getByText("Tháng 11").closest("li")).toHaveFocus();
});

test("a child who is not in Preschool has no such block", async () => {
  const { handler } = portal({});
  await renderApp("/guardian?part=observations", handler);
  await block();
  await chooseChild("Tí");
  await screen.findByRole("region", { name: "Điểm mới" });
  expect(screen.queryByRole("region", { name: "Quan sát và đánh giá" })).not.toBeInTheDocument();
});
