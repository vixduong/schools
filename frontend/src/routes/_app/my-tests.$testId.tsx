import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type MyResult, myResultQuery } from "@/api/my-tests";
import { meQuery } from "@/api/queries";
import { PageHead } from "@/components/page-head";
import { GivenAnswer, QuestionDetail } from "@/components/question-detail";
import { formatAverage } from "@/lib/grades";
import { pointsText, sayTime } from "@/lib/online-tests";
import { KINDS } from "@/lib/questions";

export const Route = createFileRoute("/_app/my-tests/$testId")({ component: Screen });

function Screen() {
  const { testId } = Route.useParams();
  const { data: me } = useSuspenseQuery(meQuery);
  const { data, isError } = useQuery(myResultQuery(me.account.id, Number(testId)));
  // One that cannot be read again may be withdrawn: what was read before does not stay.
  const result = isError ? undefined : data;
  return (
    <section className="grid gap-6">
      <p>
        <Link to="/my-tests" className="text-sm underline underline-offset-4">
          Các bài kiểm tra
        </Link>
      </p>
      <PageHead
        title="Kết quả"
        lead={
          result && (
            <span className="[overflow-wrap:anywhere]">
              {result.title} · {result.subject_name}
            </span>
          )
        }
        art="gradebook"
      />
      {isError && (
        <p role="alert" className="text-destructive">
          Không tải được kết quả. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {!isError && data === undefined && <p className="italic text-ink-3">Đang tải kết quả…</p>}
      {result === null && (
        <p className="italic text-ink-3">
          Bài này chưa có kết quả để xem: giáo viên chưa trả bài, hoặc đã thu hồi để xem lại.
        </p>
      )}
      {result && <Result result={result} />}
    </section>
  );
}

function Result({ result }: { result: MyResult }) {
  return (
    <div className="grid max-w-3xl gap-4">
      <p>
        <span className="block font-serif text-5xl font-bold tabular-nums">
          {formatAverage(result.result)}
        </span>
        <span className="text-sm text-ink-3">
          {result.number > 1 && `Bài làm lần ${result.number} · `}Nộp lúc{" "}
          {sayTime(result.submitted_at)}
        </span>
      </p>
      {!result.show_answers && (
        <p className="italic text-ink-3">Kết quả này không kèm đề và đáp án.</p>
      )}
      <ol className="divide-y divide-border">
        {result.items.map((item, i) => (
          // The questions of one result keep their places, and have no id.
          <li key={i} aria-label={`Câu ${i + 1}`} className="grid gap-3 py-4">
            <p>
              <span className="font-semibold">Câu {i + 1}</span>
              <span className="text-ink-3"> · {KINDS[item.kind]}: </span>
              <span className="font-semibold tabular-nums">
                {pointsText(item.earned)}/{pointsText(item.points)} điểm
              </span>
            </p>
            {item.content && item.options && (
              <>
                <QuestionDetail
                  question={{
                    kind: item.kind,
                    content: item.content,
                    options: item.options,
                    answer: item.key,
                    solution: item.solution,
                  }}
                  compact
                />
                <GivenAnswer
                  item={{ kind: item.kind, options: item.options }}
                  given={item.given}
                  label="Bạn trả lời"
                />
              </>
            )}
            {item.comment && (
              <p className="[overflow-wrap:anywhere] whitespace-pre-line">
                <span className="font-semibold">Nhận xét:</span> {item.comment}
              </p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
