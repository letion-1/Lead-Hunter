import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "INTRIGUE Lead Hunter",
  description: "Business acquisition intelligence dashboard",
};

export const viewport: Viewport = {
  themeColor: "#0b1526",
};

// Applies the palette chosen in Settings > Appearance before the first paint, so pages never flash.
const themeScript = `try{var t=localStorage.getItem("lh-theme");if(t==="porcelain"||t==="night")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
