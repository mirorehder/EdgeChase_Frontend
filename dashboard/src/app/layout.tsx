import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Content-Dashboard", robots: "noindex" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
