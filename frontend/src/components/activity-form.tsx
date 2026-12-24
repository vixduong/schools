import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ACTIVITIES_KEY, type Activity, activityQuery, leadsQuery } from "@/api/activities";
import { api, type Me } from "@/api/client";
import { gradesQuery } from "@/api/grades";
import { noticeAudiencesQuery } from "@/api/notices";
import { classesQuery, yearsQuery } from "@/api/timetable";
import {
  Field,
  FormError,
  fieldError,
  formMessage,
  invalidProps,
  useFocusRefused,
} from "@/components/auth-page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { activityFailure } from "@/lib/activities";
import { gradeName, isAgeGroup } from "@/lib/age-groups";
import { FormFailure } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";

/** Whom an activity can be for: a class of a school year, or the whole School in it. */
type Audience = { year: number; yearName?: string; schoolClass: number | null; label: string };

const keyOf = (a: Pick<Audience, "year" | "schoolClass">) => `${a.year}:${a.schoolClass ?? ""}`;

/** Those the member may make an activity for: the board any, a homeroom teacher the own class. */
function useAudiences(me: Me) {
  const scopes = me.capabilities.find((c) => c.action === "activity.manage")?.scopes ?? [];
  const board = scopes.some((s) => s.kind === "school" && s.access === "write");
  const years = useQuery({ ...yearsQuery, enabled: board });
  const classes = useQuery({ ...classesQuery, enabled: board });
  const own = useQuery({ ...noticeAudiencesQuery, enabled: !board });
  // Without the Grades an activity for some of them would be made for the whole School.
  const grades = useQuery({ ...gradesQuery, enabled: board });
  const read = board ? [years, classes, grades] : [own];
  // A list read before still serves when it cannot be read again: what was typed stays.
  const failed = read.some((q) => q.isError && !q.data);
  if (!read.every((q) => q.data)) return { failed };
  if (!board) {
    const mine = scopes.flatMap((s) => (s.access === "write" ? (s.school_classes ?? []) : []));
    const audiences = (own.data ?? []).flatMap(({ audience, school_class: c }): Audience[] => {
      const role = me.role_assignments.find((r) => r.school_class === c?.id);
      return audience === "homeroom_guardians" && c && role?.school_year && mine.includes(c.id)
        ? [{ year: role.school_year, schoolClass: c.id, label: `Lớp ${c.name}` }]
        : [];
    });
    return { failed, audiences };
  }
  const today = schoolClock(new Date()).day;
  const audiences = [...(years.data ?? [])]
    .filter((year) => year.ends_on >= today)
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on))
    .flatMap((year): Audience[] => [
      { year: year.id, yearName: year.name, schoolClass: null, label: "Toàn trường" },
      ...(classes.data ?? [])
        .filter((c) => c.school_year === year.id)
        .map((c) => ({
          year: year.id,
          yearName: year.name,
          schoolClass: c.id,
          label: `Lớp ${c.name}`,
        })),
    ]);
  return { failed, audiences };
}

type SessionDraft = { key: string; id?: number; on: string; starts_at: string; ends_at: string };
const blankSession = (): SessionDraft => ({
  key: crypto.randomUUID(),
  on: "",
  starts_at: "",
  ends_at: "",
});
const isWrong = (s: SessionDraft) => !s.on || !s.starts_at || s.ends_at <= s.starts_at;

type Props = {
  me: Me;
  activity?: Activity;
  onSaved: (saved: Activity) => void;
  onCancel?: () => void;
};

/** A new activity, or one changed. The form waits for its lists: its first choices are of them. */
export function ActivityForm(props: Props) {
  const draft = !props.activity || props.activity.status === "draft";
  const { audiences, failed } = useAudiences(props.me);
  const leads = useQuery(leadsQuery);
  if ((leads.isError && !leads.data) || (draft && failed))
    return (
      <p role="alert" className="text-destructive">
        Không tải được dữ liệu để soạn. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  if (!leads.data || (draft && !audiences)) return <p className="italic text-ink-3">Đang tải…</p>;
  if (draft && !audiences?.length)
    return (
      <p className="italic text-ink-3">
        Chưa có năm học hoặc lớp nào để tạo hoạt động. Nhà trường thêm ở mục Thiết lập.
      </p>
    );
  return <Form {...props} audiences={audiences ?? []} leads={leads.data} />;
}

function Form({
  activity: given,
  onSaved,
  onCancel,
  audiences,
  leads,
}: Props & { audiences: Audience[]; leads: { id: number; name: string }[] }) {
  const queryClient = useQueryClient();
  // As it was when the form opened: `expected` says which version these changes are to.
  const [activity] = useState(given);
  const draft = !activity || activity.status === "draft";
  const [values, setValues] = useState(() => ({
    audience: activity
      ? keyOf({ year: activity.school_year, schoolClass: activity.school_class ?? null })
      : keyOf(audiences[0] as Audience),
    title: activity?.title ?? "",
    description: activity?.description ?? "",
    place: activity?.place ?? "",
    capacity: activity?.capacity ? String(activity.capacity) : "",
    points: String(activity?.points ?? 0),
    sessions_needed: activity?.sessions_needed ? String(activity.sessions_needed) : "",
    grades: activity?.grades ?? [],
    needs_consent: activity?.needs_consent ?? true,
    consent_text: activity?.consent_text ?? "",
    off_grounds: activity?.off_grounds ?? false,
    registers_until: activity?.registers_until ?? "",
    lead: activity?.lead ? String(activity.lead) : "",
  }));
  const [sessions, setSessions] = useState<SessionDraft[]>(
    () => activity?.sessions?.map((s) => ({ ...s, key: String(s.id) })) ?? [blankSession()],
  );
  const form = useRef<HTMLFormElement>(null);
  const addSession = useRef<HTMLButtonElement>(null);
  const set = (part: Partial<typeof values>) => setValues({ ...values, ...part });

  const audience = audiences.find((a) => keyOf(a) === values.audience);
  const wholeSchool = values.audience.endsWith(":");
  const needsConsent = values.needs_consent || values.off_grounds;
  const manyYears = new Set(audiences.map((a) => a.year)).size > 1;
  const grades = useQuery({ ...gradesQuery, enabled: draft && wholeSchool });
  // An activity is not aimed at an age group (`activity_grades_1_to_12`).
  const numbers = [...new Set([...(grades.data ?? []).map((g) => g.number), ...values.grades])]
    .filter((number) => !isAgeGroup(number))
    .sort((a, b) => a - b);

  const save = useMutation({
    mutationFn: async () => {
      /** Blank is null; not a number would go as null too, which is no limit. */
      const whole = (name: "capacity" | "points" | "sessions_needed") => {
        const text = values[name].trim();
        if (text && !/^\d+$/.test(text)) throw activityFailure(400, { [name]: [] });
        return text ? Number(text) : null;
      };
      const always = {
        title: values.title,
        description: values.description,
        place: values.place,
        capacity: whole("capacity"),
        registers_until: values.registers_until,
        ...(values.lead && { lead: Number(values.lead) }),
        sessions: sessions.map(({ id, on, starts_at, ends_at }) => ({
          id,
          on,
          starts_at,
          ends_at,
        })),
      };
      const [year, schoolClass] = values.audience.split(":");
      // Kept from the opening on: families registered for these.
      const body = {
        ...always,
        ...(draft && {
          school_year: Number(year),
          school_class: schoolClass ? Number(schoolClass) : null,
          grades: wholeSchool ? values.grades : [],
          needs_consent: needsConsent,
          consent_text: needsConsent ? values.consent_text : "",
          off_grounds: values.off_grounds,
          points: whole("points") ?? 0,
          sessions_needed: whole("sessions_needed"),
        }),
      };
      const { data, response, error } = activity
        ? await api.PATCH("/api/setup/activities/{id}/", {
            params: { path: { id: activity.id } },
            body: { expected: activity.revision, ...body },
          })
        : // The read-only fields are in the request type; the server ignores them.
          await api.POST("/api/setup/activities/", { body: body as Activity });
      if (!data) throw activityFailure(response.status, error);
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(activityQuery(data.id).queryKey, data);
      void queryClient.invalidateQueries({ queryKey: ACTIVITIES_KEY });
      onSaved(data);
    },
    // The failure is said at once; the read tells what is saved.
    onError: () => void queryClient.invalidateQueries({ queryKey: ACTIVITIES_KEY }),
  });
  useFocusRefused(form, save.error);
  const reading = useIsFetching({ queryKey: ACTIVITIES_KEY }) > 0;
  const busy = save.isPending || (save.isError && reading);
  const unknown = save.error && !(save.error instanceof FormFailure);
  // After a refusal nothing was saved, and the focus goes to the refused field.
  const held = save.isPending || (!!unknown && reading);
  const sessionsRefused = fieldError(save.error, "sessions");

  /** A text field of the activity, under the server's name for it. */
  const input = (
    name: "title" | "place" | "capacity" | "registers_until" | "points" | "sessions_needed",
    type = "text",
  ) => ({
    id: name,
    type,
    value: values[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => set({ [name]: event.target.value }),
    ...invalidProps(save.error, name),
  });
  const change = (key: string, part: Partial<SessionDraft>) =>
    setSessions(sessions.map((s) => (s.key === key ? { ...s, ...part } : s)));

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      className="grid max-w-2xl gap-5"
    >
      {/* What is typed during the save, or before its lost answer is known, would not be in it. */}
      <fieldset disabled={held} className="contents">
        <Field id="title" label="Tên hoạt động" error={fieldError(save.error, "title")}>
          <Input maxLength={150} {...input("title")} />
        </Field>
        {draft ? (
          <>
            <Field id="audience" label="Dành cho">
              <NativeSelect
                id="audience"
                value={values.audience}
                onChange={(e) => set({ audience: e.target.value })}
              >
                {!audience && <option value={values.audience}>Đã chọn</option>}
                {audiences.map((a) => (
                  <option key={keyOf(a)} value={keyOf(a)}>
                    {manyYears && a.yearName ? `${a.label} · ${a.yearName}` : a.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {wholeSchool && numbers.length > 0 && (
              <fieldset className="min-w-0">
                <legend className="text-sm font-semibold">Chỉ các khối</legend>
                <p className="text-sm text-ink-3">Không chọn khối nào là dành cho toàn trường.</p>
                <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  {numbers.map((number) => (
                    <label
                      key={number}
                      htmlFor={`grade-${number}`}
                      className="flex items-center gap-2"
                    >
                      <Checkbox
                        id={`grade-${number}`}
                        checked={values.grades.includes(number)}
                        onCheckedChange={(checked) =>
                          set({
                            grades:
                              checked === true
                                ? [...values.grades, number].sort((a, b) => a - b)
                                : values.grades.filter((g) => g !== number),
                          })
                        }
                      />
                      {gradeName(number)}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </>
        ) : (
          <p className="text-sm text-ink-3">
            Đã mở đăng ký nên không đổi được nữa: dành cho ai, ra ngoài trường hay không, điểm hoạt
            động, và nội dung phụ huynh đồng ý. Muốn đổi thì hủy hoạt động này rồi tạo hoạt động
            khác.
          </p>
        )}
        <Field id="place" label="Địa điểm" error={fieldError(save.error, "place")}>
          <Input maxLength={150} {...input("place")} />
        </Field>
        <Field
          id="description"
          label="Mô tả cho học sinh và phụ huynh"
          error={fieldError(save.error, "description")}
        >
          <Textarea
            id="description"
            maxLength={5000}
            rows={4}
            value={values.description}
            onChange={(e) => set({ description: e.target.value })}
            {...invalidProps(save.error, "description")}
          />
        </Field>

        <fieldset className="grid min-w-0 gap-3 border-t border-border pt-3">
          <legend className="pr-2 font-semibold">Các buổi</legend>
          {sessions.map((session, i) => {
            const id = `session-${session.key}`;
            const nth = i + 1;
            const wrong =
              sessionsRefused && isWrong(session)
                ? { "aria-invalid": true as const, "aria-describedby": "sessions-error" }
                : {};
            const part = (name: "on" | "starts_at" | "ends_at", type: "date" | "time") => (
              <Input
                id={`${id}-${name}`}
                type={type}
                value={session[name]}
                onChange={(e) => change(session.key, { [name]: e.target.value })}
                {...wrong}
              />
            );
            return (
              <div key={session.key} className="grid gap-1">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1.4fr)_1fr_1fr]">
                  <div className="max-sm:col-span-2">
                    <Field id={`${id}-on`} label={`Ngày của buổi ${nth}`}>
                      {part("on", "date")}
                    </Field>
                  </div>
                  <Field id={`${id}-starts_at`} label={`Bắt đầu buổi ${nth}`}>
                    {part("starts_at", "time")}
                  </Field>
                  <Field id={`${id}-ends_at`} label={`Kết thúc buổi ${nth}`}>
                    {part("ends_at", "time")}
                  </Field>
                </div>
                {(draft || session.id === undefined) && (
                  <Button
                    type="button"
                    variant="quiet"
                    className="justify-self-start"
                    onClick={() => {
                      flushSync(() => setSessions(sessions.filter((s) => s !== session)));
                      addSession.current?.focus();
                    }}
                  >
                    Bỏ buổi {nth}
                  </Button>
                )}
              </div>
            );
          })}
          {sessionsRefused && (
            <p id="sessions-error" role="alert" className="text-sm text-destructive">
              {sessionsRefused}
            </p>
          )}
          <Button
            ref={addSession}
            type="button"
            variant="secondary"
            className="justify-self-start"
            onClick={() => {
              const added = blankSession();
              flushSync(() => setSessions([...sessions, added]));
              document.getElementById(`session-${added.key}-on`)?.focus();
            }}
          >
            Thêm buổi
          </Button>
        </fieldset>

        <div className="grid items-start gap-4 border-t border-border pt-4 sm:grid-cols-2">
          <Field
            id="registers_until"
            label="Đăng ký đến hết ngày"
            error={fieldError(save.error, "registers_until")}
          >
            <Input {...input("registers_until", "date")} />
          </Field>
          <Field id="capacity" label="Số chỗ" error={fieldError(save.error, "capacity")}>
            <Input inputMode="numeric" placeholder="Không giới hạn" {...input("capacity")} />
          </Field>
          {draft && (
            <>
              <Field id="points" label="Điểm hoạt động" error={fieldError(save.error, "points")}>
                <Input inputMode="numeric" {...input("points")} />
              </Field>
              <Field
                id="sessions_needed"
                label="Số buổi cần có mặt"
                error={fieldError(save.error, "sessions_needed")}
              >
                <Input
                  inputMode="numeric"
                  placeholder="Tất cả các buổi"
                  {...input("sessions_needed")}
                />
              </Field>
              <p className="text-sm text-ink-3 sm:col-span-2">
                Từ 0 đến 10 điểm, cho học sinh có mặt đủ số buổi. Giáo viên chủ nhiệm xem điểm này
                để tham khảo; điểm không tự xếp loại rèn luyện.
              </p>
            </>
          )}
        </div>
        <Field id="lead" label="Người phụ trách" error={fieldError(save.error, "lead")}>
          <NativeSelect
            id="lead"
            value={values.lead}
            onChange={(e) => set({ lead: e.target.value })}
            {...invalidProps(save.error, "lead")}
          >
            {!activity && <option value="">Tôi phụ trách</option>}
            {activity?.lead && !leads.some((l) => l.id === activity.lead) && (
              <option value={activity.lead}>{activity.lead_name}</option>
            )}
            {leads.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </NativeSelect>
        </Field>

        {draft && (
          <div className="grid gap-3 border-t border-border pt-4">
            <label htmlFor="off_grounds" className="flex items-center gap-2">
              <Checkbox
                id="off_grounds"
                checked={values.off_grounds}
                onCheckedChange={(checked) => set({ off_grounds: checked === true })}
              />
              Ra ngoài khuôn viên trường (luôn cần phụ huynh đồng ý)
            </label>
            <label htmlFor="needs_consent" className="flex items-center gap-2">
              <Checkbox
                id="needs_consent"
                checked={needsConsent}
                disabled={values.off_grounds}
                onCheckedChange={(checked) => set({ needs_consent: checked === true })}
              />
              Cần phụ huynh đồng ý thì học sinh mới có chỗ
            </label>
            {needsConsent && (
              <>
                <Field
                  id="consent_text"
                  label="Nội dung phụ huynh đồng ý"
                  error={fieldError(save.error, "consent_text")}
                >
                  <Textarea
                    id="consent_text"
                    maxLength={5000}
                    rows={6}
                    value={values.consent_text}
                    onChange={(e) => set({ consent_text: e.target.value })}
                    {...invalidProps(save.error, "consent_text")}
                  />
                </Field>
                <p className="text-sm text-ink-3">
                  Phụ huynh đọc nguyên văn nội dung này. Mở đăng ký rồi thì không sửa được nữa.
                </p>
              </>
            )}
          </div>
        )}
      </fieldset>
      <FormError
        message={
          unknown && !activity
            ? "Không kết nối được với máy chủ. Bản nháp có thể đã lưu: xem danh sách hoạt động trước khi lưu lại."
            : formMessage(save.error)
        }
      />
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button type="submit" disabled={busy}>
          {activity ? "Lưu" : "Lưu bản nháp"}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" disabled={held} onClick={onCancel}>
            Hủy
          </Button>
        )}
      </div>
    </form>
  );
}
