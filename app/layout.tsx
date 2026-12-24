import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skillz Vault",
  description: "Curated Codex skill catalog with desktop archive sync.",
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/icon.png", type: "image/png" },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
