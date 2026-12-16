import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Offgrid Tracker",
  description: "Authorized USB flashing station",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
