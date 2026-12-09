import type { Metadata, Viewport } from "next";
import { Fraunces, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { StoreProvider } from "@/lib/store";
import { BottomBar, TopNav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { WalletModal } from "@/components/WalletModal";
import { VerifyDrawer } from "@/components/VerifyDrawer";
import "./globals.css";

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["SOFT", "opsz"],
});

const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
});

const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Portkey — Fair tickets for louder nights",
  description: "Campus nights and live rooms in Sri Lanka. One ticket per student, capped resale, live gate QR.",
};

export const viewport: Viewport = {
  themeColor: "#060B18",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${fraunces.variable} ${jakarta.variable} ${jetbrains.variable} h-full`}>
      <body className="flex min-h-full flex-col pb-[calc(60px+env(safe-area-inset-bottom))] pt-14 md:pb-0">
        <StoreProvider>
          <TopNav />
          <main className="flex flex-1 flex-col">{children}</main>
          <Footer />
          <BottomBar />
          <WalletModal />
          <VerifyDrawer />
        </StoreProvider>
      </body>
    </html>
  );
}
