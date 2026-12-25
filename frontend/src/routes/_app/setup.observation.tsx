import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "@/api/client";
import { preschoolSettingQuery } from "@/api/observation";
import { meQuery } from "@/api/queries";
import { FormError, formMessage } from "@/components/auth-page";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { reach } from "@/lib/capabilities";
import { refusal } from "@/lib/messages";
import { MARKS } from "@/lib/observation";

export const Route = createFileRoute("/_app/setup/observation")({ component: Screen });

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const sets = reach(me, "observation.set_marks") === "write";
  return (
    <section className="grid gap-6">
      <PageHead
        title="Đánh giá mầm non"
        lead={
          sets
            ? `Nhận xét bằng chữ luôn có. Đánh dấu (${MARKS.map(({ label }) => label).join(", ")}) thì tùy trường.`
            : "Bạn không có quyền xem thiết lập này."
        }
        art="subjects"
      />
      {sets && <Marks />}
    </section>
  );
}

/** Whether stage assessments have marks, for the whole School. */
function Marks() {
  const queryClient = useQueryClient();
  const { queryKey } = preschoolSettingQuery;
  const setting = useQuery(preschoolSettingQuery);
  const [typed, setTyped] = useState<boolean>();
  const save = useMutation({
    mutationFn: async (uses_marks: boolean) => {
      const { data, response, error } = await api.PUT("/api/preschool/settings/", {
        body: { uses_marks },
      });
      if (!data) throw refusal(response.status, error, "Chưa lưu được. Tải lại trang rồi thử lại.");
      return data;
    },
    onSuccess: async (data) => {
      await queryClient.cancelQueries({ queryKey }); // a read from before the save
      queryClient.setQueryData(queryKey, data);
      setTyped(undefined);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  if (!setting.data)
    return setting.isError || setting.isPaused ? (
      <p role="alert" className="text-destructive">
        Không tải được thiết lập. Kiểm tra mạng rồi tải lại trang.
      </p>
    ) : (
      <p className="italic text-ink-3">Đang tải…</p>
    );
  const { uses_marks: used } = setting.data;
  const shown = typed ?? used;
  return (
    <form
      className="grid max-w-2xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending) save.mutate(shown);
      }}
    >
      <div className="flex items-start gap-2 max-sm:min-h-11">
        <Checkbox
          id="uses-marks"
          className="mt-1"
          checked={shown}
          disabled={save.isPending}
          aria-describedby="uses-marks-help"
          onCheckedChange={(checked) => {
            save.reset();
            setTyped(checked === true);
          }}
        />
        <label htmlFor="uses-marks">Dùng đánh dấu trong đánh giá giai đoạn</label>
      </div>
      <p id="uses-marks-help" className="text-sm">
        Tắt thì không ai thấy đánh dấu nữa, kể cả phụ huynh; những gì đã đánh dấu vẫn được giữ. Bật
        lại thì phụ huynh thấy ở những giai đoạn được công bố khi trường đang dùng đánh dấu.
      </p>
      <FormError message={formMessage(save.error)} />
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" className="max-sm:h-11" disabled={save.isPending || shown === used}>
          Lưu
        </Button>
        <p role="status" className="text-sm italic text-ink-3">
          {save.isSuccess && `Đã lưu. Trường ${used ? "đang dùng" : "không dùng"} đánh dấu.`}
        </p>
      </div>
    </form>
  );
}
