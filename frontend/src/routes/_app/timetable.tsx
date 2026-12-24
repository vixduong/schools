import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { gradesQuery } from "@/api/grades";
import { meQuery } from "@/api/queries";
import {
  bellPeriodsQuery,
  classesQuery,
  classTimetableQuery,
  membershipsQuery,
  roleAssignmentsQuery,
  roomsQuery,
  subjectsQuery,
  yearsQuery,
} from "@/api/timetable";
import { Field } from "@/components/auth-page";
import { BellSchedule } from "@/components/bell-schedule";
import { PageHead } from "@/components/page-head";
import { TimetableGrid } from "@/components/timetable-grid";
import { NativeSelect } from "@/components/ui/native-select";
import { isAgeGroup } from "@/lib/age-groups";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/timetable")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const access = reach(me, "school.configure");
  if (!access) {
    return (
      <section>
        <PageHead
          title="Thời khóa biểu"
          lead="Bạn không có quyền xem thời khóa biểu của trường."
          art="timetable"
        />
      </section>
    );
  }
  return <Timetable canEdit={access === "write"} />;
}

function Timetable({ canEdit }: { canEdit: boolean }) {
  const years = useQuery(yearsQuery);
  const classes = useQuery(classesQuery);
  const grades = useQuery(gradesQuery);
  const subjects = useQuery(subjectsQuery);
  const rooms = useQuery(roomsQuery);
  const assignments = useQuery(roleAssignmentsQuery);
  const people = useQuery(membershipsQuery);

  const [pickedYear, setPickedYear] = useState<number>();
  const [pickedClass, setPickedClass] = useState<number>();
  const [unsaved, setUnsaved] = useState(0);
  /** Another class, year or page drops the periods not saved yet: ask first. */
  const mayLeave = () =>
    unsaved === 0 || window.confirm(`${unsaved} tiết đã đổi chưa được lưu và sẽ mất. Vẫn chuyển?`);
  useBlocker({
    // A session that ends goes to /login whatever is unsaved.
    shouldBlockFn: ({ next }) => next.pathname !== "/login" && !mayLeave(),
    enableBeforeUnload: unsaved > 0,
    disabled: unsaved === 0,
  });
  const today = new Date().toLocaleDateString("sv"); // yyyy-mm-dd, local
  const schoolYear =
    years.data?.find((y) =>
      pickedYear ? y.id === pickedYear : y.starts_on <= today && today <= y.ends_on,
    ) ?? years.data?.at(-1);
  const year = schoolYear?.id;
  // A Preschool class has no periods (`not_for_preschool`).
  const ageGroups = grades.data?.filter((g) => isAgeGroup(g.number)).map((g) => g.id);
  const ofYear = classes.data?.filter((c) => c.school_year === year) ?? [];
  const yearClasses = ageGroups ? ofYear.filter((c) => !ageGroups.includes(c.grade)) : [];
  const schoolClass = yearClasses.some((c) => c.id === pickedClass)
    ? pickedClass
    : yearClasses[0]?.id;

  const periods = useQuery({ ...bellPeriodsQuery(year ?? 0), enabled: year !== undefined });
  const entries = useQuery({
    // Who edits gets the last planned week: saving today's over it would delete the plan.
    ...classTimetableQuery(schoolClass ?? 0, canEdit ? schoolYear?.ends_on : undefined),
    enabled: schoolClass !== undefined,
  });

  const all = [years, classes, grades, subjects, rooms, assignments, people, periods, entries];
  const loading = all.some((q) => q.isLoading);
  const failed = all.some((q) => q.isError);

  return (
    <section className="grid gap-8">
      <PageHead
        title="Thời khóa biểu"
        lead={
          canEdit
            ? "Chạm vào một tiết để sửa. Tuần mới áp dụng từ ngày bạn chọn, tuần cũ vẫn được giữ."
            : "Thời khóa biểu của các lớp, chỉ để xem."
        }
        art="timetable"
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Không tải được dữ liệu. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {loading && !failed && <p className="italic text-ink-3">Đang tải…</p>}
      {years.data?.length === 0 && (
        <p className="italic text-ink-3">Chưa có năm học nào. Tạo năm học trước khi xếp lịch.</p>
      )}
      {year !== undefined && (
        <>
          <div className="flex flex-wrap gap-4">
            <Field id="school-class" label="Lớp">
              <NativeSelect
                id="school-class"
                value={schoolClass ?? ""}
                disabled={yearClasses.length === 0}
                onChange={(e) => mayLeave() && setPickedClass(Number(e.target.value))}
              >
                {yearClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="school-year" label="Năm học">
              <NativeSelect
                id="school-year"
                value={year}
                onChange={(e) => mayLeave() && setPickedYear(Number(e.target.value))}
              >
                {years.data?.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          {yearClasses.length === 0 && classes.data && grades.data && (
            <p className="italic text-ink-3">
              {ofYear.length > 0
                ? "Năm học này chỉ có lớp mầm non, không học theo tiết."
                : "Năm học này chưa có lớp nào."}
            </p>
          )}
          {schoolYear &&
            schoolClass !== undefined &&
            periods.data &&
            entries.data &&
            subjects.data &&
            rooms.data &&
            assignments.data &&
            people.data && (
              <TimetableGrid
                key={schoolClass}
                schoolClass={schoolClass}
                className={yearClasses.find((c) => c.id === schoolClass)?.name ?? ""}
                yearStartsOn={schoolYear.starts_on}
                periods={periods.data}
                entries={entries.data}
                subjects={subjects.data}
                rooms={rooms.data}
                assignments={assignments.data}
                people={people.data}
                classNames={new Map(classes.data?.map((c) => [c.id, c.name]))}
                canEdit={canEdit}
                onUnsaved={setUnsaved}
              />
            )}
          {periods.data && (
            <BellSchedule key={year} periods={periods.data} schoolYear={year} canEdit={canEdit} />
          )}
        </>
      )}
    </section>
  );
}
