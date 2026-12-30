import type { Metadata } from "next";
import { AssistantPage } from "@/features/ai-assistant/components/AssistantPage";

export const metadata: Metadata = { title: "AI Assistant Settings - Actual Bench" };

export default function Page() {
  return <AssistantPage view="settings" />;
}
