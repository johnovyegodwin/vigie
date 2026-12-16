import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "VIGIE — autonomous crisis command",
  description: "AI agents that watch satellite data for wildfires and run the first hour of the response.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
