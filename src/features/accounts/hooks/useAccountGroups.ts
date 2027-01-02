"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getTransport } from "@/lib/actual";
import { isAccountGroupsUnsupported } from "@/lib/api/accountGroups";
import { useConnectionStore, selectActiveInstance } from "@/store/connection";
import { useStagedStore } from "@/store/staged";
import type { AccountGroup } from "@/types/entities";
import type { StagedMap } from "@/types/staged";

/**
 * Fetches account groups into the staged store.
 *
 * Account groups need Actual 26.9+ (and, in HTTP API mode, an actual-http-api
 * that exposes `/accountgroups`). A server without them must not break the
 * Accounts page, so an "unsupported" answer resolves to `null` and
 * `supported` is false; every group control keys off that.
 */
export function useAccountGroups(options: { enabled?: boolean } = {}) {
  const connection = useConnectionStore(selectActiveInstance);
  const loadAccountGroups = useStagedStore((s) => s.loadAccountGroups);

  const query = useQuery<AccountGroup[] | null>({
    queryKey: ["accountGroups", connection?.id],
    queryFn: async () => {
      if (!connection) throw new Error("No active connection");
      const transport = getTransport(connection);
      if (!transport.getAccountGroups) return null;
      try {
        return await transport.getAccountGroups();
      } catch (error) {
        if (isAccountGroupsUnsupported(error)) return null;
        throw error;
      }
    },
    enabled: !!connection && (options.enabled ?? true),
    // staleTime/gcTime/refetchOn* are set globally in queryClient.ts.
  });

  useEffect(() => {
    if (query.data) loadAccountGroups(query.data);
  }, [query.data, loadAccountGroups]);

  return {
    ...query,
    /** True once the server has answered and it has account groups. */
    supported: Array.isArray(query.data),
  };
}

/** Said when rules that use account groups are imported or exported before the groups were read. */
export const GROUPS_NOT_READ = "These rules use account groups, which could not be read yet. Try again in a moment.";

/**
 * The staged account groups once the server has given them; undefined before that, after a failed read and on a server without
 * them. An empty map means that the budget has none, so a group a rule names is only called deleted when that is known.
 */
export function useKnownAccountGroups(): StagedMap<AccountGroup> | undefined {
  const { data } = useAccountGroups(), staged = useStagedStore((s) => s.accountGroups);
  // Read is not yet staged: the copy follows a moment later.
  return data?.every((group) => Object.hasOwn(staged, group.id)) ? staged : undefined;
}
