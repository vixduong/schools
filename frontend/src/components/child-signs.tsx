import { useMutationState, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LEAVE_SEND_KEY } from "@/api/leave";
import { receivedNoticesQuery } from "@/api/notices";
import {
  type Child,
  childActivitiesQuery,
  childMedicineQuery,
  childMonthQuery,
  childTodayQuery,
  dayPermissionsQuery,
  handOversQuery,
  medicineSendKey,
} from "@/api/portal";
import { meQuery } from "@/api/queries";
import { familyStateOf } from "@/lib/activities";
import { viDate } from "@/lib/attendance";
import { reachesStudent } from "@/lib/capabilities";
import { familyDay } from "@/lib/pickup";
import { CHILD_PARTS, type ChildPart, partSearch } from "@/lib/preschool";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

/** Whether the last request sent under the key was refused, while its form stands. */
const useRefused = (mutationKey: readonly unknown[]) =>
  useMutationState({ filters: { mutationKey }, select: ({ state }) => state.status }).at(-1) ===
  "error";

/** What of a Preschool child needs the family today, whichever part of the page is open: each with
 * the part it is in. What cannot be read is said: no sign must not mean that nothing was looked at. */
export function ChildSigns({ child, open }: { child: Child; open: ChildPart }) {
  const { data: me } = useSuspenseQuery(meQuery);
  const today = schoolClock(useNow()).day;
  const enabled = reachesStudent(me, "pickup.manage", child.id);
  const day = useQuery(childTodayQuery(child.id, today));
  const medicine = useQuery(childMedicineQuery(child.id));
  const days = useQuery(childMonthQuery(child.id, today.slice(0, 7)));
  const handOvers = useQuery({ ...handOversQuery(child.id), enabled });
  const permissions = useQuery({ ...dayPermissionsQuery(child.id), enabled });
  const activities = useQuery(childActivitiesQuery(child.id));
  const notices = useQuery(receivedNoticesQuery);

  // Sent, and refused after another part was opened: its form is out of sight.
  const medicineRefused = useRefused(medicineSendKey(child.id));
  const leaveRefused = useRefused([...LEAVE_SEND_KEY, child.id]);

  const signs: { part: ChildPart; text: string }[] = [];
  const say = (part: ChildPart, text: string) => signs.push({ part, text });
  if (medicineRefused && open !== "today")
    say("today", "Yêu cầu cho thuốc gửi bị lỗi. Mở ra xem lại.");
  if (leaveRefused && open !== "leave") say("leave", "Đơn xin nghỉ gửi bị lỗi. Mở ra xem lại.");
  for (const { medicine: name, status, in_force, from_on, to_on, given } of medicine.data ?? []) {
    if (status !== "open" || today < from_on || to_on < today) continue;
    if (!in_force) say("today", `${name}: trường không cho nữa. Nếu vẫn cần, gửi yêu cầu mới.`);
    else if (!given.some((giving) => giving.on === today && giving.was_given))
      say("today", `${name}: hôm nay chưa ghi là đã cho.`);
  }
  if (days.data?.days.some((day) => day.on === today && day.health_notes.length))
    say("today", "Giáo viên có ghi về sức khỏe của trẻ hôm nay.");
  const handed = handOvers.data?.filter((row) => row.on === today) ?? [];
  if (familyDay(handed, true).mistakes.length)
    say("today", "Lần ghi đón trẻ hôm nay đã được sửa lại.");
  for (const { name, on, used, ask_the_school } of permissions.data ?? [])
    if (!used && ask_the_school)
      say(
        "pickup",
        `${name} chưa đón được${on === today ? "" : ` ngày ${viDate(on)}`}. Hãy hỏi nhà trường.`,
      );
    else if (!used && on === today) say("pickup", `${name} được phép đón hôm nay.`);
  for (const activity of activities.data ?? [])
    if (familyStateOf(activity).awaits)
      say("activities", `Hoạt động “${activity.title}” đang chờ phụ huynh đồng ý.`);
  const unread = notices.data?.filter((notice) => !notice.read_at).length;
  if (unread) say("notices", `${unread} thông báo chưa đọc.`);

  const sources = [
    { part: "today", what: "điểm danh hôm nay", queries: [day] },
    { part: "today", what: "các yêu cầu cho thuốc", queries: [medicine] },
    { part: "today", what: "ghi chú sức khỏe", queries: [days] },
    { part: "pickup", what: "việc đón trẻ", queries: [handOvers, permissions] },
    { part: "activities", what: "các hoạt động", queries: [activities] },
    { part: "notices", what: "thông báo", queries: [notices] },
  ] as const;
  for (const { part, what, queries } of sources)
    if (queries.some((query) => query.isError || query.isPaused))
      say(part, `Không tải được ${what}.`);
  const waiting =
    sources.some(({ queries }) => queries.some((query) => query.isLoading)) ||
    (day.data === null && !day.isError && !day.isPaused); // that of an earlier day
  if (!signs.length && !waiting) return null;
  return (
    <section aria-labelledby="child-signs" className="mt-6 grid gap-1 bg-[var(--color-select)] p-3">
      <h2 id="child-signs" className="font-sans font-semibold">
        Cần xem hôm nay
      </h2>
      <ul className="list-disc pl-5">
        {signs.map(({ part, text }, i) => (
          // Two medicines may have one name.
          <li key={i} className="wrap-anywhere">
            <span className="mr-3">{text}</span>
            {part !== open && (
              <Link
                to="/guardian"
                search={partSearch(child.id, part)}
                resetScroll={false}
                // This link goes once its part is open: the reader is taken to the parts.
                onClick={() => {
                  const parts = document.getElementById("child-parts");
                  parts?.focus({ preventScroll: true });
                  parts?.scrollIntoView?.({ block: "start" });
                }}
                className="inline-block py-1.5 text-sm underline underline-offset-4"
              >
                Mở {CHILD_PARTS[part]}
              </Link>
            )}
          </li>
        ))}
      </ul>
      {waiting && <p className="italic text-ink-3">Đang xem hôm nay có gì cần báo…</p>}
    </section>
  );
}
