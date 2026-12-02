import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/providers/theme-provider";
import { ErrorBoundary } from "@/components/error-boundary";
import { ServiceWorkerRegistrar } from "@/components/pwa/service-worker-registrar";
import brand from "@/lib/pwa/brand.json";
import "./globals.css";

// A swap mid-load resizes every label the bar and the lists are measured by, so
// the font is taken only when it is already there and the fallback stands in
// otherwise: the next page load picks it up.
const inter = Inter({ subsets: ["latin"], variable: "--font-sans", display: "optional" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono", display: "optional" });

export const metadata: Metadata = {
  title: brand.name,
  description: brand.description,
  applicationName: brand.name,
  // iOS ignores the manifest's display mode. these tags are how a home-screen
  // install gets its own window and title.
  appleWebApp: {
    capable: true,
    title: brand.shortName,
    statusBarStyle: "default",
  },
  // Next emits the standards-track `mobile-web-app-capable`. iOS 16.4+ reads the
  // manifest's `display` as well, but older versions only honour Apple's legacy
  // tag, so both are sent.
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
};

/**
 * `viewportFit: "cover"` lets an installed app paint under the status bar and
 * home indicator; the shell compensates with `env(safe-area-inset-*)` padding
 * (see `.shell-frame` in globals.css).
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: brand.themeColor.light },
    { media: "(prefers-color-scheme: dark)", color: brand.themeColor.dark },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Admin accent overrides, rendered before the first paint so a custom
            accent never flashes the default orange. */}
        {/* eslint-disable-next-line @next/next/no-css-tags -- served from the database, not a file */}
        <link rel="stylesheet" href="/api/branding/theme" data-branding-theme="" />
      </head>
      <body className={`${inter.variable} ${geistMono.variable} font-sans`}>
        <ThemeProvider>
          <ErrorBoundary>{children}</ErrorBoundary>
          <Toaster />
        </ThemeProvider>
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
