import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import { GRADEBOOK_KEY, type MyPair, myGradebooksQuery } from "@/api/grades";
import { FormError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { FormFailure } from "@/lib/messages";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_app/gradebook/")({ component: Screen });

const NO_SETUP: Record<string, string> = {
  no_subject_load:
    "Trường chưa nhập số tiết một năm của môn này ở khối này. Nhờ quản trị trường nhập ở Số tiết các môn.",
  no_primary_code:
    "Môn học chưa được gắn với môn tiểu học nên chưa mở được sổ. Nhờ quản trị trường chọn trong Môn học.",
  no_profile_version: "Chưa có quy định đánh giá áp dụng cho lớp này. Hãy liên hệ nhà trường.",
  semester_locked: "Học kỳ này của lớp đã khóa nên không mở được sổ mới.",
};

function Screen() {
  const mine = useQuery(myGradebooksQuery);
  return (
    <section className="grid gap-6">
      <PageHead
        title="Sổ điểm"
        lead="Chọn môn, lớp và học kỳ bạn dạy để vào sổ; chưa có sổ thì mở mới."
        art="gradebook"
      />
      {mine.isPending && <p className="italic text-ink-3">Đang tải các lớp bạn dạy…</p>}
      {mine.isError && (
        <p role="alert" className="text-destructive">
          Không tải được danh sách. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {mine.data?.length === 0 && (
        <p className="italic text-ink-3">Bạn chưa dạy môn nào trong năm học này.</p>
      )}
      <ul className="grid max-w-2xl divide-y divide-border">
        {mine.data?.map((pair) => (
          <PairRow key={`${pair.subject}-${pair.school_class}`} pair={pair} />
        ))}
      </ul>
    </section>
  );
}

function PairRow({ pair }: { pair: MyPair }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [refused, setRefused] = useState<string>();
  const open = useMutation({
    mutationFn: async (term: number) => {
      const { data, response, error } = await api.POST("/api/setup/gradebooks/", {
        body: { term, subject: pair.subject, school_class: pair.school_class },
      });
      if (data) return data;
      const code = Object.values((error ?? {}) as Record<string, string[]>)
        .flat()
        .find((c) => c in NO_SETUP);
      if (code) throw new FormFailure(NO_SETUP[code], {});
      if (response.status === 400)
        throw new FormFailure("Không mở được sổ. Hãy liên hệ nhà trường.", {});
      throw new Error(`HTTP ${response.status}`);
    },
    onSuccess: (book) => {
      queryClient.invalidateQueries({ queryKey: GRADEBOOK_KEY });
      navigate({ to: "/gradebook/$gradebookId", params: { gradebookId: String(book.id) } });
    },
    onError: (error) => setRefused(formMessage(error)),
  });
  return (
    <li className="grid gap-2 py-3">
      <p>
        <span className="font-semibold">{pair.subject_name}</span>
        <span className="text-ink-3"> · lớp {pair.class_name}</span>
      </p>
      <div className="flex flex-wrap gap-3">
        {pair.terms.map((term) =>
          term.gradebook ? (
            <Button key={term.term} asChild variant="secondary">
              <Link
                to="/gradebook/$gradebookId"
                params={{ gradebookId: String(term.gradebook) }}
                aria-label={`${term.term_name}, ${pair.subject_name} lớp ${pair.class_name}`}
              >
                {term.term_name}
              </Link>
            </Button>
          ) : (
            <Button
              key={term.term}
              variant="quiet"
              disabled={open.isPending}
              aria-label={`Mở sổ ${term.term_name}, ${pair.subject_name} lớp ${pair.class_name}`}
              onClick={() => {
                setRefused(undefined);
                open.mutate(term.term);
              }}
            >
              Mở sổ {term.term_name}
            </Button>
          ),
        )}
      </div>
      <FormError message={refused} />
    </li>
  );
}
