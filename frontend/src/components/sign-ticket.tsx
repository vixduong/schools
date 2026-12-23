import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toSignQuery } from "@/api/report-cards";
import { Ticket } from "@/components/ticket";
import { Button } from "@/components/ui/button";

/** The report cards the member may sign now, on one ticket; nothing when there are none, or no
 * signing provider. */
export function SignTicket() {
  const toSign = useQuery(toSignQuery);
  if (toSign.isError)
    return (
      <p role="alert" className="text-destructive">
        Không tải được các học bạ cần ký. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  const groups = toSign.data ?? [];
  if (groups.length === 0) return null;
  const classes = [...new Set(groups.map((group) => group.class_name))];
  const cards = new Set(groups.flatMap((group) => group.cards.map((card) => card.id)));
  return (
    <Ticket pin="open" state="Học bạ chờ bạn ký" reference={`Lớp ${classes.join(", ")}`}>
      {cards.size > 0 && <p className="text-sm text-ink-3">{cards.size} học bạ</p>}
      {groups.some((group) => group.waiting !== null) && (
        <p className="text-sm">Có yêu cầu ký đang chờ bạn xác nhận trên điện thoại.</p>
      )}
      <Button asChild variant="quiet" className="mt-2 justify-self-start">
        <Link to="/sign">Mở để ký</Link>
      </Button>
    </Ticket>
  );
}
