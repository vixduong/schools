import { createFileRoute } from "@tanstack/react-router";
import { PageHead } from "@/components/page-head";

export const Route = createFileRoute("/_app/students/$studentId")({ component: Screen });

function Screen() {
  return (
    <section>
      <PageHead
        title="Hồ sơ học sinh"
        lead="Thông tin, điểm, chuyên cần và học bạ của học sinh sẽ hiện ở đây."
        art="gradebook"
      />
    </section>
  );
}
