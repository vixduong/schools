import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { api } from "@/api/client";
import { MY_TESTS_KEY, type MyTest, myTestsQuery } from "@/api/my-tests";
import { meQuery } from "@/api/queries";
import rest from "@/art/rest.webp";
import { FormError, formMessage } from "@/components/auth-page";
import { ContentView } from "@/components/content/content-view";
import { ContinueLink } from "@/components/my-test-tickets";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LIMIT, within } from "@/lib/attempts";
import { sayTime, startFailure, TEST_KINDS } from "@/lib/online-tests";

export const Route = createFileRoute("/_app/my-tests/")({ component: Screen });

const STATES: Record<MyTest["state"], string> = {
  open: "Đang mở",
  upcoming: "Sắp mở",
  done: "Đã xong",
};

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const tests = useQuery(myTestsQuery(me.account.id));
  const [starting, setStarting] = useState<number | null>(null);
  // One that turns out to run is gone on with, not started.
  const asked = tests.data?.find((test) => test.id === starting && !test.running);
  return (
    <section className="grid gap-6">
      <PageHead
        title="Bài kiểm tra"
        lead="Bài làm trên máy, trong giờ mở của lớp."
        art="gradebook"
      />
      {tests.isPending && <p className="italic text-ink-3">Đang tải bài kiểm tra…</p>}
      {tests.isError && (
        <p role="alert" className="text-destructive">
          Không tải được bài kiểm tra. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {tests.data?.length === 0 && (
        <div>
          <img src={rest} alt="" width={390} height={291} className="w-52" />
          <p className="italic text-ink-3">Chưa có bài kiểm tra nào cho lớp bạn.</p>
        </div>
      )}
      {(Object.keys(STATES) as MyTest["state"][]).map((state) => {
        const found = tests.data?.filter((test) => test.state === state) ?? [];
        if (!found.length) return null;
        return (
          <section key={state} aria-labelledby={state} className="grid max-w-3xl gap-2">
            <h2 id={state} className="font-serif text-2xl font-bold">
              {STATES[state]}
            </h2>
            <ul className="divide-y divide-border">
              {found.map((test) => (
                <Row key={test.id} test={test}>
                  {test.state === "open" &&
                    (test.running ? (
                      <ContinueLink test={test} attempt={test.running} id={`test-${test.id}`} />
                    ) : (
                      <Button
                        id={`test-${test.id}`}
                        className="justify-self-start"
                        aria-label={`Bắt đầu làm, ${test.title}`}
                        onClick={() => setStarting(test.id)}
                      >
                        Bắt đầu làm
                      </Button>
                    ))}
                  {test.released && (
                    <Button asChild variant="secondary" className="justify-self-start">
                      <Link
                        to="/my-tests/$testId"
                        params={{ testId: String(test.id) }}
                        aria-label={`Xem kết quả, ${test.title}`}
                      >
                        Xem kết quả
                      </Link>
                    </Button>
                  )}
                </Row>
              ))}
            </ul>
          </section>
        );
      })}
      {asked && (
        <StartDialog test={asked} isFetching={tests.isFetching} onClose={() => setStarting(null)} />
      )}
    </section>
  );
}

function Row({ test, children }: { test: MyTest; children: ReactNode }) {
  const used = test.attempts_used;
  return (
    <li className="grid gap-2 py-4 [overflow-wrap:anywhere]">
      <h3 className="font-semibold">{test.title}</h3>
      <p className="text-sm text-ink-3">
        {test.subject_name} · {TEST_KINDS[test.kind]} · {test.minutes} phút
        {test.attempts > 1 && ` · được làm ${test.attempts} lần`}
      </p>
      <p className="text-sm tabular-nums">
        {sayTime(test.opens_at)} đến {sayTime(test.closes_at)}
      </p>
      {used > 0 && <p className="text-sm">Đã làm {used} lần</p>}
      {test.state === "done" && used === 0 && <p className="text-sm">Bạn chưa làm bài này</p>}
      {test.state !== "done" && test.instructions && <ContentView document={test.instructions} />}
      {children}
    </li>
  );
}

function StartDialog({
  test,
  isFetching,
  onClose,
}: {
  test: MyTest;
  isFetching: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const mutationKey = ["start-attempt", test.id];
  const start = useMutation({
    mutationKey,
    mutationFn: async () => {
      const { data, response, error } = await within(
        LIMIT,
        api.POST("/api/online-tests/my-tests/{id}/attempts/", {
          params: { path: { id: test.id } },
        }),
      );
      if (!data) throw startFailure(response.status, error);
      return data;
    },
    // Here, not beside the press: this dialog goes when the list hears of the start first.
    onSuccess: ({ id }) =>
      void navigate({ to: "/my-tests/attempts/$attemptId", params: { attemptId: String(id) } }),
    // Started or not, the list is the server's word. A failure is said without waiting for it.
    onSettled: (_, error) => {
      const read = queryClient.invalidateQueries({ queryKey: MY_TESTS_KEY });
      return error ? undefined : read;
    },
  });
  // After a lost answer the list tells whether it has started: nothing is sent again before.
  const held = start.isPending || (start.isError && isFetching);
  return (
    <Dialog open onOpenChange={(open) => !open && !start.isPending && onClose()}>
      <DialogContent
        showCloseButton={!start.isPending}
        // The button that opened it may be a link by now, under the same id.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(`test-${test.id}`)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Bắt đầu làm bài?</DialogTitle>
          <p className="font-semibold [overflow-wrap:anywhere]">{test.title}</p>
          <DialogDescription>
            Bạn có {test.minutes} phút, tính từ lúc bấm và không dừng lại được. Bài đóng lúc{" "}
            {sayTime(test.closes_at)}: hết giờ đóng thì hết giờ làm.
          </DialogDescription>
        </DialogHeader>
        <FormError message={formMessage(start.error)} />
        <DialogFooter>
          <Button variant="secondary" disabled={start.isPending} onClick={onClose}>
            Để sau
          </Button>
          <Button
            disabled={held}
            onClick={() => {
              // A second press may come before the button is off.
              if (queryClient.isMutating({ mutationKey })) return;
              start.mutate();
            }}
          >
            Bắt đầu làm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
