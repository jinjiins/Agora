import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agora for SPARTA DSMC",
  description: "2D/3D SPARTA DSMC pre- and post-processor for grid refinement, atmospheric modeling, boundary setup, and log diagnostics",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
