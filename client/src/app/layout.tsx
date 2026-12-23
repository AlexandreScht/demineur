import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "sonner";
import GlobalSettingsButton from "@/components/GlobalSettingsButton";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Demineurs V2",
  description: "Démineur coopératif en temps réel.",
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
        <GlobalSettingsButton />
        <Toaster
          position="top-center"
          theme="dark"
          offset={{ top: 'calc(env(safe-area-inset-top) + 8px)' }}
          mobileOffset={{ top: 'calc(env(safe-area-inset-top) + 8px)' }}
          toastOptions={{
            style: {
              background: 'rgba(17, 23, 45, 0.7)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              backdropFilter: 'blur(24px) saturate(180%)',
              WebkitBackdropFilter: 'blur(24px) saturate(180%)',
              color: '#e8ecff',
              boxShadow: '0 20px 60px -15px rgba(0, 0, 0, 0.6)',
            },
            classNames: {
              toast: 'rounded-2xl',
              title: 'text-cyan-accent font-bold',
              description: 'text-slate-300',
              actionButton: 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold',
              cancelButton: 'bg-white/10 hover:bg-white/20 text-slate-200',
            },
          }}
        />
      </body>
    </html>
  );
}
