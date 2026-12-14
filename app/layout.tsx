import type { Metadata } from "next";
import Script from "next/script";
import "./site.css";

export const metadata: Metadata = {
  title: "Facet — Gem Auctions",
  description: "A considered marketplace for exceptional, certified gemstones.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Playfair+Display:wght@500;600;700&display=swap"
          rel="stylesheet"
        />
        <link rel="stylesheet" href="/styles.css" />
        <link rel="stylesheet" href="/seller.css" />
        <link rel="stylesheet" href="/buyer.css" />
      </head>
      <body>
        {children}
        <Script src="/api-config.js" strategy="beforeInteractive" />
      </body>
    </html>
  );
}
