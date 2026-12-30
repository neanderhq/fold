import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./globals.css";
import "@/components/house/actions-and-data.css";
import "@/components/house/motion.css";
import "@/components/house/loader.css";
import "@/components/house/auth.css";
import "@/components/house/standard.css";
import "./fold.css";
import type { ReactNode } from "react";
import { themeScript } from "@/components/house/theme";

export const metadata = { title: { default: "Neander Form Builder", template: "%s · Neander Form Builder" }, description: "Build forms, share them and keep every response in one place.",
  icons: {
    icon: [{ url: "/product-mark.svg", type: "image/svg+xml", sizes: "any" }, ...[16, 32, 48].map(size => ({ url: `/product-mark-${size}.png`, type: "image/png", sizes: `${size}x${size}` }))],
    apple: { url: "/product-mark-180.png", type: "image/png", sizes: "180x180" },
  } };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning>
    {/* Light and dark belong to the people who work here. A public form keeps the look its owner chose. */}
    <head><script dangerouslySetInnerHTML={{ __html: `if(!location.pathname.startsWith("/f/"))${themeScript}` }} /></head>
    <body>{children}</body>
  </html>;
}
