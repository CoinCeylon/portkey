import { Suspense } from "react";
import { ManageEventClient } from "./ManageEventClient";

export default function ManageEventPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-[1168px] px-4 py-10 md:px-6">
          <div className="h-10 w-64 rounded-control bg-surface" />
        </div>
      }
    >
      <ManageEventClient />
    </Suspense>
  );
}
