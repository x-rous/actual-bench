"use client";

import dynamic from "next/dynamic";
import { useAiPins, useAiProviders } from "@/features/ai-assistant/api";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";

/** The lookups are loaded only for somebody who pinned something. */
const PinnedSection = dynamic(() => import("@/features/ai-assistant/components/PinnedSection").then((m) => m.PinnedSection), { ssr: false });

export function OverviewPinned() {
  const connection = useConnectionStore(selectActiveInstance), available = useAiProviders().data?.available;
  const pins = useAiPins(available ? connection?.budgetSyncId : null).data?.pins;
  return connection && pins?.length ? <PinnedSection key={connection.id} connection={connection} pins={pins} /> : null;
}
