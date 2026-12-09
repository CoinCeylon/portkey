import { Suspense } from "react";
import { ScanClient } from "./ScanClient";

export default function ScanPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-[560px] px-4 py-10">
          <div className="h-96 rounded-control bg-surface" />
        </div>
      }
    >
      <ScanClient />
    </Suspense>
  );
}
