import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { transferConsentsQuery } from "@/api/report-cards";
import { Ticket } from "@/components/ticket";
import { Button } from "@/components/ui/button";

/** The transfers families agreed to, on one ticket; nothing when there are none. */
export function TransferTicket() {
  const consents = useQuery(transferConsentsQuery);
  if (consents.isError)
    return (
      <p role="alert" className="text-destructive">
        Không tải được các yêu cầu chuyển học bạ. Kiểm tra mạng rồi tải lại trang.
      </p>
    );
  if (!consents.data?.length) return null;
  const cards = consents.data.flatMap((consent) => consent.cards);
  const left = cards.filter((card) => card.package === null).length;
  return (
    <Ticket pin="open" state="Yêu cầu chuyển học bạ" reference={`${consents.data.length} yêu cầu`}>
      <p className="text-sm text-ink-3">
        {left > 0
          ? `${left} học bạ chưa có gói`
          : cards.length > 0
            ? "Các học bạ đều đã có gói"
            : "Chưa có học bạ nào được phát hành"}
      </p>
      <Button asChild variant="quiet" className="mt-2 justify-self-start">
        <Link to="/transfers">Mở để xem</Link>
      </Button>
    </Ticket>
  );
}
