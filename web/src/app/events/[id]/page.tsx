import { Suspense } from "react";
import { EventDetail, EventDetailSkeleton } from "./EventDetail";

export default function EventPage() {
  return (
    <Suspense fallback={<EventDetailSkeleton />}>
      <EventDetail />
    </Suspense>
  );
}
