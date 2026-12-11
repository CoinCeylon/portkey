import { Suspense } from "react";
import { LoginClient } from "./LoginClient";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-[920px] px-4 py-12 md:px-6">
          <div className="h-10 w-64 rounded-control bg-surface" />
          <div className="mt-8 grid gap-3 md:grid-cols-3">
            <div className="h-44 rounded-control border border-subtle bg-surface" />
            <div className="h-44 rounded-control border border-subtle bg-surface" />
            <div className="h-44 rounded-control border border-subtle bg-surface" />
          </div>
        </div>
      }
    >
      <LoginClient />
    </Suspense>
  );
}
