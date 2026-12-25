import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { activitiesQuery } from "@/api/activities";
import { api } from "@/api/client";
import { childrenQuery } from "@/api/portal";
import { meQuery } from "@/api/queries";
import { ModeToggle } from "@/components/mode-toggle";
import { Button } from "@/components/ui/button";
import { countUnkeptAnswers } from "@/lib/attempts";
import { preschoolOnly, reach, readsLessons } from "@/lib/capabilities";
import {
  clearDrafts,
  countAttemptDrafts,
  countCommentDrafts,
  countDayDrafts,
  countDrafts,
  countGrowthDrafts,
  countLessonDrafts,
  countLogDrafts,
  countMarkDrafts,
  countQuestionDrafts,
  countRatingDrafts,
  countSessionDrafts,
  countStageDrafts,
  countTestDrafts,
  unsavedText,
} from "@/lib/drafts";
import { cn } from "@/lib/utils";

const navLink =
  "whitespace-nowrap px-1 py-2 underline-offset-4 hover:underline data-[status=active]:pen-under data-[status=active]:font-semibold data-[status=active]:no-underline";

export function AppShell() {
  const { data: me } = useSuspenseQuery(meQuery);
  const children = useQuery(childrenQuery);
  // Any member of staff may be put in charge of an activity: whoever makes none sees the link once
  // there is one for them.
  const manages = !!reach(me, "activity.manage");
  const activities = useQuery({
    ...activitiesQuery,
    enabled: !manages && me.role_assignments.length > 0,
  });
  // The principal board has ten links: they keep a row of their own.
  const crowded = manages && !!reach(me, "school.configure");
  const queryClient = useQueryClient();
  const router = useRouter();

  const [signOutFailed, setSignOutFailed] = useState(false);

  // Only a confirmed sign-out leaves the screen: on a shared computer a failed one must not look
  // like success while the session is still live.
  async function signOut() {
    // Signing out removes this person's drafts from the browser: ask first.
    const unkept = countUnkeptAnswers(me.account.id);
    const waiting = countDrafts(me.account.id) + unkept;
    const comments = countCommentDrafts(me.account.id);
    const ratings = countRatingDrafts(me.account.id);
    const questions = countQuestionDrafts(me.account.id);
    const tests = countTestDrafts(me.account.id);
    const answers = countAttemptDrafts(me.account.id) + unkept;
    const lessons = countLessonDrafts(me.account.id);
    const days = countDayDrafts(me.account.id);
    const marks = countMarkDrafts(me.account.id);
    const participants = countSessionDrafts(me.account.id);
    const logs = countLogDrafts(me.account.id);
    const measured = countGrowthDrafts(me.account.id);
    const stages = countStageDrafts(me.account.id);
    const counted =
      comments +
      ratings.parts +
      questions +
      tests.parts +
      answers +
      lessons +
      days +
      marks +
      participants +
      logs.parts +
      measured +
      stages.parts;
    const unsaved = unsavedText(
      waiting - counted,
      comments,
      ratings.students,
      questions,
      tests.tests,
      answers,
      lessons,
      days,
      marks,
      participants,
      logs.children,
      measured,
      stages.children,
    );
    if (
      waiting > 0 &&
      !window.confirm(`Còn ${unsaved} chưa lưu trên máy này. Đăng xuất sẽ xóa chúng. Đăng xuất?`)
    )
      return;
    const { response } = await api.POST("/api/auth/logout/").catch(() => ({ response: null }));
    if (!response?.ok) {
      setSignOutFailed(true);
      return;
    }
    clearDrafts(me.account.id);
    queryClient.clear();
    router.history.push("/login");
  }

  return (
    <>
      <header className="pen-under z-[var(--z-sticky-nav)] bg-card sm:sticky! sm:top-0">
        <div className="container flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2 sm:gap-x-5">
          <Link to="/" className="font-serif text-xl leading-tight font-bold no-underline">
            {me.school.name}
          </Link>
          <nav
            aria-label="Chính"
            className={cn(
              "flex flex-1 flex-wrap items-center gap-x-3 max-xl:order-last max-xl:basis-full",
              crowded && "order-last basis-full",
            )}
          >
            <Link to="/" className={navLink}>
              Hôm nay
            </Link>
            {!!children.data?.length && (
              <Link to="/guardian" className={navLink}>
                Học tập
              </Link>
            )}
            {/* A Guardian and a student hold no role: the gradebook is a staff page. A Preschool class
                has none. */}
            {me.role_assignments.length > 0 && !preschoolOnly(me) && (
              <Link to="/gradebook" className={navLink}>
                Sổ điểm
              </Link>
            )}
            {/* A Primary teacher may write tests and lessons by the matrix, but the server refuses the
                lessons and there is no bank to make a test from. */}
            {reach(me, "question.view") && (
              <>
                <Link to="/questions" className={navLink}>
                  Ngân hàng câu hỏi
                </Link>
                <Link to="/tests" className={navLink}>
                  Bài kiểm tra
                </Link>
                <Link to="/lessons" className={navLink}>
                  Bài giảng
                </Link>
              </>
            )}
            {reach(me, "tests.take") && (
              <Link to="/my-tests" className={navLink}>
                Bài kiểm tra
              </Link>
            )}
            {readsLessons(me) && (
              <Link to="/my-lessons" className={navLink}>
                Bài giảng
              </Link>
            )}
            <Link to="/notices" className={navLink}>
              Thông báo
            </Link>
            {(manages || !!activities.data?.length) && (
              <Link to="/activities" className={navLink}>
                Hoạt động
              </Link>
            )}
            {reach(me, "semester.lock") && (
              <Link to="/semester-locks" className={navLink}>
                Khóa học kỳ
              </Link>
            )}
            {reach(me, "school.configure") && (
              <>
                <Link to="/timetable" className={navLink}>
                  Thời khóa biểu
                </Link>
                <Link to="/setup" className={navLink}>
                  Thiết lập
                </Link>
              </>
            )}
          </nav>
          <span
            className={cn(
              "text-sm max-xl:ml-auto max-sm:mr-auto max-sm:ml-0",
              crowded && "sm:ml-auto",
            )}
          >
            {me.account.display_name}
          </span>
          <ModeToggle />
          <Button variant="quiet" onClick={signOut}>
            Đăng xuất
          </Button>
          {signOutFailed && (
            <p role="alert" className="w-full text-sm text-destructive">
              Chưa đăng xuất được. Kiểm tra mạng rồi bấm Đăng xuất lại.
            </p>
          )}
        </div>
      </header>
      <main className="container py-6 sm:py-8">
        <Outlet />
      </main>
    </>
  );
}
