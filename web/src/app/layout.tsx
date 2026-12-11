import type { Metadata, Viewport } from "next";
import { Azeret_Mono, Bricolage_Grotesque, Schibsted_Grotesk } from "next/font/google";
import { StoreProvider } from "@/lib/store";
import { BottomBar, TopNav } from "@/components/Nav";
import { Footer } from "@/components/Footer";
import { WalletModal } from "@/components/WalletModal";
import { VerifyDrawer } from "@/components/VerifyDrawer";
import "./globals.css";

const bricolage = Bricolage_Grotesque({
  variable: "--font-display",
  subsets: ["latin"],
});

const schibsted = Schibsted_Grotesk({
  variable: "--font-sans",
  subsets: ["latin"],
});

const azeret = Azeret_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Portkey — Campus nights & fair tickets",
  description: "Campus nights and live rooms in Sri Lanka. One ticket per student, capped resale, live gate QR.",
};

export const viewport: Viewport = {
  themeColor: "#F6F7F9",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="light"
      suppressHydrationWarning
      className={`${bricolage.variable} ${schibsted.variable} ${azeret.variable} h-full`}
    >
      <body className="flex min-h-full flex-col pb-[calc(60px+env(safe-area-inset-bottom))] pt-14 md:pb-0">
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var p=new URLSearchParams(location.search).get("theme");var s=JSON.parse(localStorage.getItem("portkey:v3")||"{}");var t=(p==="dark"||p==="light")?p:(s.theme==="dark"?"dark":"light");document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="light";}})();`,
          }}
        />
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
