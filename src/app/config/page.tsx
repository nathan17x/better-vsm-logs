import type { Metadata } from "next";
import { ConfigForm } from "@/components/vsm/config-form";

export const metadata: Metadata = { title: "Servers · VSM Log Stream" };

export default function ConfigPage() {
  return <ConfigForm />;
}
