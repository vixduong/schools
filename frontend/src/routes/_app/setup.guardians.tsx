import { queryOptions, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import { gradesQuery } from "@/api/grades";
import { meQuery } from "@/api/queries";
import type { components } from "@/api/schema";
import { classesQuery, membershipsQuery, ok, yearsQuery } from "@/api/timetable";
import { Field } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { PickupDialog } from "@/components/pickup-parts";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { isAgeGroup } from "@/lib/age-groups";
import { reach } from "@/lib/capabilities";
import { RELATIONS } from "@/lib/pickup";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";
import { useOnline } from "@/lib/use-online";

export const Route = createFileRoute("/_app/setup/guardians")({ component: Screen });

type GuardianLink = components["schemas"]["GuardianLink"];
/** As they were on the screen: a later reading does not change what is being asked. */
type Asked = { link: GuardianLink; guardian: string; child: string; schoolClass: string };

const HEADING = "guardians-heading";

const inForce = ({ valid_from, valid_to }: GuardianLink, today: string) =>
  valid_from <= today && (!valid_to || valid_to >= today);

const linksQuery = queryOptions({
  queryKey: ["setup", "guardian-links"],
  queryFn: () => ok(api.GET("/api/setup/guardian-links/"), "guardian links"),
});
const studentsQuery = queryOptions({
  queryKey: ["setup", "students"],
  queryFn: () => ok(api.GET("/api/setup/students/"), "students"),
});
const pupilsQuery = (schoolClass: number, on: string) =>
  queryOptions({
    queryKey: ["setup", "enrollments", schoolClass, on],
    queryFn: () =>
      ok(
        api.GET("/api/setup/enrollments/", {
          params: { query: { school_class: schoolClass, on } },
        }),
        "enrollments",
      ),
  });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const access = reach(me, "school.configure");
  if (!access)
    return (
      <PageHead
        title="Phụ huynh đón trẻ"
        lead="Bạn không có quyền xem phụ huynh của trẻ."
        art="subjects"
      />
    );
  return <Guardians canEdit={access === "write"} />;
}

/** The Guardians of each child of a Preschool class, and whether the School lets them collect it. */
function Guardians({ canEdit }: { canEdit: boolean }) {
  const today = schoolClock(useNow()).day;
  const online = useOnline();
  const queryClient = useQueryClient();
  const years = useQuery(yearsQuery);
  const grades = useQuery(gradesQuery);
  const allClasses = useQuery(classesQuery);
  const students = useQuery(studentsQuery);
  const members = useQuery(membershipsQuery);
  const links = useQuery(linksQuery);
  const [picked, setPicked] = useState<number>();
  const [asked, setAsked] = useState<Asked>();
  const [said, setSaid] = useState("");

  const year = years.data?.find((one) => one.starts_on <= today && today <= one.ends_on)?.id;
  const ageGroups = grades.data?.filter((one) => isAgeGroup(one.number)).map((one) => one.id);
  const classes = allClasses.data
    ?.filter((one) => one.school_year === year && ageGroups?.includes(one.grade))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  const classId = picked ?? classes?.[0]?.id;
  const schoolClass = classes?.find((one) => one.id === classId)?.name ?? "";
  const pupils = useQuery({ ...pupilsQuery(classId ?? 0, today), enabled: classId !== undefined });
  const queries = [years, grades, allClasses, students, members, links, pupils];
  const failed = queries.some((one) => one.isError);
  const ready = students.data && members.data && links.data && pupils.data;
  const children = pupils.data
    ?.map(({ student }) => ({
      id: student,
      name: students.data?.find((one) => one.id === student)?.full_name ?? "",
      links: (links.data ?? []).filter((one) => one.student === student && inForce(one, today)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));

  return (
    <section className="grid gap-6">
      <PageHead
        title="Phụ huynh đón trẻ"
        lead={
          <>
            {!canEdit && "Chỉ để xem. "}
            Trang này chỉ ghi phụ huynh bị chặn ở đây. Ban giám hiệu có thể chặn thêm người trong
            mục Đón trẻ của lớp; trang này không cho biết điều đó. Hỏi ban giám hiệu trước khi trả
            lời phụ huynh.
          </>
        }
        art="subjects"
      />
      {(failed || !online) && (
        <p role="alert" className="text-destructive">
          {online
            ? "Không tải được dữ liệu. Kiểm tra mạng rồi tải lại trang."
            : "Không có mạng. Những gì đang hiện có thể đã cũ."}
        </p>
      )}
      {classes?.length === 0 && years.data && grades.data && (
        <p className="italic text-ink-3">Năm học này chưa có lớp mầm non nào.</p>
      )}
      {!!classes?.length && (
        <div className="max-w-56">
          <Field id="school-class" label="Lớp">
            <NativeSelect
              id="school-class"
              value={classId}
              onChange={(event) => {
                setSaid("");
                setPicked(Number(event.target.value));
              }}
            >
              {classes.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      <h2 id={HEADING} tabIndex={-1} className="sr-only">
        Trẻ của lớp
      </h2>
      <p role="status" className="font-semibold empty:hidden">
        {said}
      </p>
      {!ready && classes?.length !== 0 && !failed && online && (
        <p className="italic text-ink-3">Đang tải…</p>
      )}
      {ready && children?.length === 0 && (
        <p className="italic text-ink-3">Hôm nay lớp này chưa có trẻ nào.</p>
      )}
      {ready &&
        children?.map((child) => (
          <section
            key={child.id}
            aria-labelledby={`child-${child.id}`}
            className="grid max-w-2xl gap-1"
          >
            <h3 id={`child-${child.id}`} className="text-lg font-semibold wrap-anywhere">
              {child.name}
            </h3>
            {child.links.length === 0 && (
              <p className="italic text-ink-3">Chưa có phụ huynh nào.</p>
            )}
            <ul className="divide-y divide-border">
              {child.links.map((link) => {
                const guardian =
                  members.data?.find((one) => one.id === link.membership)?.display_name ?? "";
                const asks = { link, guardian, child: child.name, schoolClass };
                return (
                  <li
                    key={link.id}
                    id={`guardian-link-${link.id}`}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                  >
                    <div className="min-w-0 wrap-anywhere">
                      <p>{guardian}</p>
                      <p className="text-sm text-ink-3">{RELATIONS[link.relation]}</p>
                      <p
                        className={link.may_collect ? "text-sm" : "font-semibold text-destructive"}
                      >
                        {link.may_collect ? "Không bị chặn ở trang này" : "Không được đón"}
                      </p>
                    </div>
                    {canEdit && (
                      <Button
                        variant="secondary"
                        className="max-sm:h-11"
                        aria-label={titleOf(asks)}
                        onClick={() => {
                          setSaid("");
                          // Before the question opens: a reading on its way is from before the press.
                          void queryClient.invalidateQueries({ queryKey: linksQuery.queryKey });
                          setAsked(asks);
                        }}
                      >
                        {link.may_collect ? "Không cho đón" : "Bỏ chặn"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      {asked && (
        <MayCollectDialog
          asked={asked}
          now={links.data?.find((one) => one.id === asked.link.id && inForce(one, today))}
          onDone={(words) => {
            setSaid(words);
            setAsked(undefined);
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
    </section>
  );
}

const titleOf = ({ link, guardian, child }: Asked) =>
  link.may_collect
    ? `Không cho ${guardian} đón ${child}`
    : `Bỏ chặn ${guardian} đón ${child} ở trang này`;

function MayCollectDialog({
  asked,
  now,
  onDone,
  onClose,
}: {
  asked: Asked;
  /** The link as it was last read; none once it has ended. */
  now?: GuardianLink;
  onDone: (words: string) => void;
  onClose: () => void;
}) {
  const { link, guardian, child, schoolClass } = asked;
  const stops = link.may_collect;
  const links = useQuery(linksQuery);
  const online = useOnline();
  const waits = !links.isFetchedAfterMount || links.isFetching;
  let blocked: string | undefined;
  if (!online) blocked = "Không có mạng nên chưa đổi được.";
  else if (links.isError && !links.isFetching)
    blocked = "Không đọc lại được danh sách nên chưa đổi được. Đóng lại rồi thử lại.";
  let saved = `Đã bỏ chặn ${guardian} ở trang này. Nếu ban giám hiệu còn chặn thì ${guardian} vẫn không đón được ${child}.`;
  if (!now)
    saved = `${guardian} không còn là phụ huynh của ${child} ở trường nên không đổi được ở trang này.`;
  else if (stops) saved = `${guardian} không được đón ${child} nữa.`;
  return (
    <PickupDialog
      queryKey={linksQuery.queryKey}
      rowId={`guardian-link-${link.id}`}
      otherwiseId={HEADING}
      title={titleOf(asked)}
      lead={
        stops
          ? `Hệ thống từ chối ghi là ${guardian} đã đón ${child}, kể cả người do ${guardian} thêm hoặc cho phép đón. Giáo viên của lớp thấy cảnh báo. ${guardian} chỉ thấy dòng nhắc hỏi nhà trường.`
          : `Chỉ bỏ chặn ở trang này. Nếu ban giám hiệu còn chặn ${guardian} trong mục Đón trẻ của lớp thì ${guardian} vẫn không đón được.`
      }
      label={stops ? "Không cho đón" : "Bỏ chặn"}
      describedBy="guardian-asked"
      destructive={stops}
      done={now?.may_collect !== link.may_collect}
      waits={waits}
      blocked={blocked}
      send={() =>
        api.PATCH("/api/setup/guardian-links/{id}/", {
          params: { path: { id: link.id } },
          body: { may_collect: !stops },
        })
      }
      onDone={() => onDone(saved)}
      onClose={onClose}
    >
      {() => (
        <>
          <p id="guardian-asked" className="font-semibold wrap-anywhere">
            {guardian} ({RELATIONS[link.relation]}) · {child}, lớp {schoolClass}
          </p>
          {waits && !blocked && <p className="italic text-ink-3">Đang đọc lại danh sách…</p>}
        </>
      )}
    </PickupDialog>
  );
}
