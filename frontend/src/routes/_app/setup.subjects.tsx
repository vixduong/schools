import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import { meQuery } from "@/api/queries";
import type { components } from "@/api/schema";
import { subjectsQuery } from "@/api/timetable";
import { FormError } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { reach } from "@/lib/capabilities";
import { NETWORK } from "@/lib/messages";

export const Route = createFileRoute("/_app/setup/subjects")({ component: Screen });

type Subject = components["schemas"]["Subject"];
type PrimaryCode = components["schemas"]["PrimaryCodeEnum"];

/** The subjects of the Primary curriculum, in the order the select offers them. */
const PRIMARY_NAMES: Record<PrimaryCode, string> = {
  vietnamese: "Tiếng Việt",
  maths: "Toán",
  foreign_language_1: "Ngoại ngữ 1",
  ethics: "Đạo đức",
  nature_society: "Tự nhiên và Xã hội",
  history_geography: "Lịch sử và Địa lí",
  science: "Khoa học",
  informatics_technology: "Tin học và Công nghệ",
  physical_education: "Giáo dục thể chất",
  music: "Âm nhạc",
  fine_arts: "Mĩ thuật",
  experiential: "Hoạt động trải nghiệm",
  ethnic_language: "Tiếng dân tộc thiểu số",
  other: "Môn khác",
};

const REFUSED: Record<string, string> = {
  subject_primary_code_frozen_by_gradebooks: "Môn đã có sổ điểm tiểu học nên không đổi được.",
  subject_active_primary_code_key: "Một môn khác của trường đã chọn môn tiểu học này.",
};

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const access = reach(me, "school.configure");
  if (!access) {
    return (
      <section>
        <PageHead
          title="Môn học"
          lead="Bạn không có quyền xem môn học của trường."
          art="subjects"
        />
      </section>
    );
  }
  return <Subjects canEdit={access === "write"} />;
}

function Subjects({ canEdit }: { canEdit: boolean }) {
  const subjects = useQuery(subjectsQuery);
  const active = subjects.data?.filter((s) => s.is_active) ?? [];
  return (
    <section className="grid gap-6">
      <PageHead
        title="Môn học"
        lead={
          <>
            Lớp Tiểu học chỉ mở được sổ điểm của môn đã chọn môn học tiểu học; lựa chọn này quyết
            định sổ có cột điểm kiểm tra nào.
            {canEdit ? " Không đổi được khi môn đã có sổ điểm tiểu học." : " Chỉ để xem."}
          </>
        }
        art="subjects"
      />
      {subjects.isPending && <p className="italic text-ink-3">Đang tải…</p>}
      {subjects.isError && (
        <p role="alert" className="text-destructive">
          Không tải được dữ liệu. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {subjects.data && active.length === 0 && (
        <p className="italic text-ink-3">Chưa có môn học nào.</p>
      )}
      {active.length > 0 && (
        <table className="w-full max-w-2xl text-sm">
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="px-2 py-2 text-left font-semibold">
                Môn
              </th>
              <th scope="col" className="px-2 py-2 text-left font-semibold">
                Môn học tiểu học
              </th>
            </tr>
          </thead>
          <tbody>
            {active.map((subject) => (
              <SubjectRow key={subject.id} subject={subject} canEdit={canEdit} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function SubjectRow({ subject, canEdit }: { subject: Subject; canEdit: boolean }) {
  const queryClient = useQueryClient();
  // What was picked, or null while the row shows the server's code.
  const [picked, setPicked] = useState<string | null>(null);
  const served = subject.primary_code ?? "";
  const code = picked ?? served;
  const save = useMutation({
    mutationFn: async () => {
      const { data, response, error } = await api.PATCH("/api/setup/subjects/{id}/", {
        params: { path: { id: subject.id } },
        body: { primary_code: (code || null) as PrimaryCode | null },
      });
      if (data) return data;
      if (response.status === 400) {
        const [name] = (error as { constraint?: string[] } | undefined)?.constraint ?? [];
        throw new Error(REFUSED[name ?? ""] ?? "Không lưu được môn học tiểu học này.");
      }
      throw new Error(NETWORK);
    },
    // The row follows the server again once the refetch has brought the saved code.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: subjectsQuery.queryKey });
      setPicked(null);
    },
  });
  const changed = code !== served;
  return (
    <tr className="border-b border-border">
      <th scope="row" className="px-2 py-1 text-left font-normal wrap-anywhere">
        {subject.name}
      </th>
      <td className="px-2 py-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
          <NativeSelect
            aria-label={`Môn học tiểu học của ${subject.name}`}
            className="w-52 max-w-full"
            value={code}
            disabled={!canEdit || save.isPending}
            aria-invalid={save.isError || undefined}
            onChange={(event) => {
              setPicked(event.target.value);
              save.reset();
            }}
          >
            <option value="">Chưa chọn</option>
            {Object.entries(PRIMARY_NAMES).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </NativeSelect>
          {canEdit && (
            <Button
              variant="quiet"
              disabled={!changed || save.isPending}
              onClick={() => save.mutate()}
              aria-label={`Lưu môn học tiểu học của ${subject.name}`}
            >
              Lưu
            </Button>
          )}
          {save.isSuccess && !changed && <span className="text-xs italic text-ink-3">Đã lưu</span>}
        </div>
        <FormError message={save.error?.message} />
      </td>
    </tr>
  );
}
