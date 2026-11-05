import type { Metadata, Viewport } from "next";
import "./globals.css";
import { IS_DUMMY } from "@/lib/tables";

export const metadata: Metadata = {
  title: IS_DUMMY ? "DUMMY · RM Stock Portal (rough work)" : "High Spirit · RM Stock Portal",
  description:
    "Browse raw-material stock by Thaily and capture a photo for every serial number.",
  icons: {
    icon: "/logo.png",
    shortcut: "/logo.png",
    apple: "/logo.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#0f7d8a",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin=""
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap"
        />
        {/* Apply saved theme before paint to avoid a flash. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem('rmsp.theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}`,
          }}
        />
      </head>
      <body>
        {IS_DUMMY && (
          <div className="dummy-banner" role="note">
            DUMMY PORTAL · rough work only. Nothing here changes the real stock portal.
          </div>
        )}
        {IS_DUMMY && <div className="dummy-tag" aria-hidden="true">DUMMY</div>}
        {children}
      </body>
    </html>
  );
}
