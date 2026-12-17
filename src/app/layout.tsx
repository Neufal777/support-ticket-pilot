import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProvider } from "next-themes";
import { AppFooter } from "@/components/app-footer";
import { AppSidebar, StaleBanner } from "@/components/app-sidebar";
import { PausedBanner } from "@/components/pause-switch";
import { LiveProvider } from "@/components/live-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Ticket Pilot",
  description: "End-to-end resolution of support tickets with Claude",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${geistSans.variable} ${geistMono.variable} min-h-dvh antialiased bg-background text-foreground`}>
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
          <TooltipProvider delayDuration={200}>
            <LiveProvider>
              <div className="flex min-h-dvh flex-col lg:flex-row">
                <AppSidebar />
                <div className="flex min-w-0 flex-1 flex-col">
                  <StaleBanner />
                  <PausedBanner />
                  <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 pb-20 pt-8 md:px-8 xl:px-10">{children}</main>
                  <AppFooter />
                </div>
              </div>
              <Toaster richColors position="bottom-right" />
            </LiveProvider>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
