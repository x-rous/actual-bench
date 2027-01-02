"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, Upload, Plus, Sparkles, Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageLayout } from "@/components/layout/PageLayout";
import { CSV_MAX_BYTES } from "@/lib/csv";
import { useStagedStore } from "@/store/staged";
import { GROUPS_NOT_READ, useAccountGroups } from "@/features/accounts/hooks/useAccountGroups";
import { useRules } from "../hooks/useRules";
import { exportRulesToCsv } from "../csv/rulesCsvExport";
import { csvUsesAccountGroup, importRulesFromCsv } from "../csv/rulesCsvImport";
import type { SkipReason } from "../csv/rulesCsvImport";
import { usesAccountGroup } from "../utils/ruleFields";
import { RulesTable } from "./RulesTable";
import { RuleDrawer } from "./RuleDrawer";
import { MergeRulesDialog } from "./MergeRulesDialog";
import { GeneraliseRuleDialog } from "./GeneraliseRuleDialog";
import { RulesImportResultDialog } from "./RulesImportResultDialog";

export function RulesView() {
  const { data: loadedRules, isLoading, isError, error, refetch } = useRules();
  // Accounts, payees, and categories are prefetched by AppShell via
  // usePreloadEntities — no need to subscribe here.

  const router = useRouter();
  const searchParams = useSearchParams();
  const payeeIdFilter    = searchParams.get("payeeId");
  const categoryIdFilter = searchParams.get("categoryId");
  const accountIdFilter  = searchParams.get("accountId");

  const importInputRef = useRef<HTMLInputElement>(null);

  const stagedRules          = useStagedStore((s) => s.rules);
  const stagedPayees         = useStagedStore((s) => s.payees);
  const stagedCategories     = useStagedStore((s) => s.categories);
  const stagedAccounts       = useStagedStore((s) => s.accounts);
  const stagedCategoryGroups = useStagedStore((s) => s.categoryGroups);
  const stagedAccountGroups  = useStagedStore((s) => s.accountGroups);
  const { data: readGroups, refetch: readGroupsAgain } = useAccountGroups();
  const pushUndo             = useStagedStore((s) => s.pushUndo);
  const stageNew             = useStagedStore((s) => s.stageNew);

  // Opened from the start when navigated here with ?new=1 (the parameter itself is removed below).
  const [drawerOpen, setDrawerOpen]       = useState(() => searchParams.get("new") === "1");
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [mergeRuleIds, setMergeRuleIds]   = useState<string[]>([]);
  const [mergeDefaultDeleteOriginals, setMergeDefaultDeleteOriginals] = useState(false);
  const [mergeReturnTo, setMergeReturnTo] = useState<string | null>(null);
  const [importResult, setImportResult]   = useState<{ imported: number; skipped: number; skipReasons: SkipReason[] } | null>(null);
  const mergeReportedRef                 = useRef<string | null>(null);
  const [mergeHandled, setMergeHandled]  = useState<string | null>(null);
  const mergeConfirmedRef                = useRef(false);
  const generaliseReportedRef            = useRef(false);
  const generaliseConfirmedRef           = useRef(false);

  const ruleCount = Object.values(stagedRules).filter((s) => !s.isDeleted).length;

  function openNewRule()            { setEditingRuleId(null); setDrawerOpen(true); }
  function openEditRule(id: string) { setEditingRuleId(id);   setDrawerOpen(true); }

  // ?new=1 only asks for the drawer to open, which it already did; the parameter is taken off the address.
  useEffect(() => {
    if (searchParams.get("new") === "1") router.replace("/rules");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?merge=id1,id2&from=...&intent=... (e.g. from a Merge button on a Rule Diagnostics finding) asks for the merge dialog. What the
  // address asks for is worked out here, once the staged store is populated: validating the ids earlier would falsely report the
  // rules as missing on a cold load.
  const mergeParam = searchParams.get("merge");
  const mergeFrom = searchParams.get("from");
  // The rules are read by a query and then copied into the staged store, so "loaded" is not "in the store". The store has caught up
  // when the rules it holds from the server (not those only staged here) are exactly the ones that were read: a rule that is simply not
  // copied yet would be reported missing, and rules still held from the previous budget would be offered for a merge, which an empty
  // result would otherwise hide.
  const hydrated = useMemo(() => {
    if (isLoading || loadedRules === undefined) return false;
    const held = Object.entries(stagedRules).filter(([, entry]) => !entry.isNew);
    return held.length === loadedRules.length && loadedRules.every((rule) => Object.hasOwn(stagedRules, rule.id));
  }, [isLoading, loadedRules, stagedRules]);
  const mergeIntent = useMemo((): { status: "invalid" | "missing" } | { status: "ready"; ids: string[] } | null => {
    if (!hydrated || !mergeParam) return null;
    const ids = mergeParam.split(",").filter((s) => s.length > 0);
    if (ids.length < 2) return { status: "invalid" };
    // Own properties only: an id in the address such as "constructor" must not find something on the object's prototype.
    if (ids.some((id) => !Object.hasOwn(stagedRules, id) || stagedRules[id].isDeleted)) return { status: "missing" };
    return { status: "ready", ids };
  }, [hydrated, mergeParam, stagedRules]);

  // A valid request opens the dialog once, as it becomes valid. Later changes to the rules do not open it again, and the dialog
  // can be closed while the address still carries the request.
  if (mergeIntent?.status === "ready" && mergeHandled !== mergeParam) {
    setMergeHandled(mergeParam);
    setMergeRuleIds(mergeIntent.ids);
    // Pre-tick "Delete originals" whenever the merge was kicked off from
    // diagnostics — clicking Merge on either a duplicate-group or a
    // near-duplicate finding is a clear "I want to consolidate these" intent.
    setMergeDefaultDeleteOriginals(mergeFrom === "diagnostics");
    setMergeReturnTo(mergeFrom === "diagnostics" ? "/rules/diagnostics" : null);
  }

  // Only the complaint about a request that cannot be honoured is a side effect. A request that has opened the dialog is settled: what
  // the merge does to the rules afterwards (deleting the originals, say) must not turn it into a complaint, or send the page away
  // from where the merge was meant to leave it.
  useEffect(() => {
    if (!mergeIntent || mergeIntent.status === "ready" || mergeHandled === mergeParam || mergeReportedRef.current === mergeParam) return;
    mergeReportedRef.current = mergeParam;
    if (mergeIntent.status === "missing") toast.error("One of the rules to merge no longer exists in the current working set.");
    router.replace("/rules");
  }, [mergeIntent, mergeParam, mergeHandled, router]);

  // The generalise dialog is opened by the URL rather than mirrored into state:
  // `?generalise=<id>&from=...`, which is what the Generalise button on a Rule
  // Diagnostics finding navigates to. Deriving it means the back button and a
  // shared link behave the same as the click, and nothing has to be
  // synchronised in an effect.
  const generaliseParam = searchParams.get("generalise");
  const generaliseRule = generaliseParam ? stagedRules[generaliseParam] : undefined;
  const generaliseRuleId =
    !isLoading && generaliseParam && generaliseRule && !generaliseRule.isDeleted
      ? generaliseParam
      : null;
  const generaliseReturnTo =
    searchParams.get("from") === "diagnostics" ? "/rules/diagnostics" : null;

  // Only the complaint is a side effect: a link naming a rule that has since
  // been deleted should say so rather than open an empty dialog. Waits for the
  // store, so a cold load does not report a rule that is merely not there yet.
  useEffect(() => {
    if (generaliseReportedRef.current) return;
    if (isLoading || !generaliseParam) return;
    const entry = useStagedStore.getState().rules[generaliseParam];
    if (entry && !entry.isDeleted) return;
    generaliseReportedRef.current = true;
    toast.error("That rule no longer exists in the current working set.");
    router.replace("/rules");
  }, [isLoading, generaliseParam, router]);

  function handleGeneraliseOpenChange(open: boolean) {
    if (open) return;
    // Closing means leaving the URL that opened it. A confirmation has already
    // navigated, so only the cancel path routes here.
    if (!generaliseConfirmedRef.current) {
      if (generaliseReturnTo) {
        router.push(generaliseReturnTo);
      } else {
        router.replace("/rules");
      }
    }
    generaliseConfirmedRef.current = false;
  }

  function handleGeneraliseConfirmed(id: string) {
    generaliseConfirmedRef.current = true;
    // Back to the findings when that is where the intent came from, so the next
    // one is one click away; otherwise show the rewritten rule.
    router.push(generaliseReturnTo ?? `/rules?highlight=${id}`);
  }

  function handleMergeOpenChange(open: boolean) {
    if (open) return;
    setMergeRuleIds([]);
    // If a confirmation just navigated, do not push again. Otherwise this is
    // the cancel path — return to diagnostics if that's where we came from,
    // else strip the merge params so a refresh doesn't re-open the dialog.
    if (!mergeConfirmedRef.current) {
      if (mergeReturnTo) {
        router.push(mergeReturnTo);
      } else if (searchParams.get("merge")) {
        router.replace("/rules");
      }
    }
    mergeConfirmedRef.current = false;
    setMergeReturnTo(null);
    setMergeDefaultDeleteOriginals(false);
  }

  function handleMergeConfirmed(newRuleId: string) {
    mergeConfirmedRef.current = true;
    if (mergeReturnTo) {
      router.push(mergeReturnTo);
    } else {
      // Highlight the newly-merged rule on the rules table.
      router.replace(`/rules?highlight=${newRuleId}`);
    }
  }

  // ── Export ────────────────────────────────────────────────────────────────────

  /** Names of account groups can only be written and read once the groups are here. */
  function groupsMissing(needed: boolean): boolean {
    if (!needed || readGroups !== undefined) return false;
    void readGroupsAgain();
    toast.error(GROUPS_NOT_READ);
    return true;
  }

  function handleExportCsv() {
    if (groupsMissing(Object.values(stagedRules).some((s) => !s.isDeleted && usesAccountGroup(s.entity)))) return;
    const csv = exportRulesToCsv(stagedRules, {
      payees:         stagedPayees,
      categories:     stagedCategories,
      accounts:       stagedAccounts,
      categoryGroups: stagedCategoryGroups,
      accountGroups:  stagedAccountGroups,
    });
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = "rules.csv";
    try {
      a.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 100);
    }
  }

  // ── Import ────────────────────────────────────────────────────────────────────

  function handleImportCsv(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.size > CSV_MAX_BYTES) {
      toast.error("File is too large (max 5 MB).");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result;
      if (typeof text !== "string") return;

      if (groupsMissing(csvUsesAccountGroup(text))) return;
      // Read fresh state at callback time for accurate name resolution
      const store = useStagedStore.getState();
      const result = importRulesFromCsv(text, {
        payees:         store.payees,
        categories:     store.categories,
        accounts:       store.accounts,
        categoryGroups: store.categoryGroups,
        accountGroups:  store.accountGroups,
      });

      if ("error" in result) {
        toast.error(result.error);
        return;
      }

      pushUndo();
      for (const payee of result.newPayees) stageNew("payees", payee);
      for (const rule  of result.rules)     stageNew("rules",  rule);

      if (result.skipReasons.length > 0) {
        setImportResult({ imported: result.rules.length, skipped: result.skipped, skipReasons: result.skipReasons });
      } else if (result.rules.length === 0) {
        toast.warning(
          result.skipped > 0
            ? `No rules imported - ${result.skipped} row(s) skipped.`
            : "No valid rules found in CSV."
        );
      } else {
        const suffix = result.skipped > 0 ? ` (${result.skipped} skipped)` : "";
        toast.success(`Imported ${result.rules.length} rule${result.rules.length !== 1 ? "s" : ""}${suffix}.`);
      }
    };

    reader.readAsText(file, "utf-8");
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <PageLayout
      title="Rules"
      count={`${ruleCount} rule${ruleCount !== 1 ? "s" : ""}`}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      scrollManaged
      actions={
        <>
          <input
            ref={importInputRef}
            type="file"
            accept=".csv"
            className="hidden"
            onChange={handleImportCsv}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push("/rules/diagnostics")}
            aria-label="Open rule diagnostics"
            title="Open rule diagnostics"
          >
            <Stethoscope />
            Diagnostics
          </Button>
          {/* Someone asking "why wasn't this import assigned?" is on this page,
              not inside a tool called Payee Cleanup. Same second-entry-point
              pattern as Diagnostics above. */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push("/payees/cleanup?tab=rule-gaps")}
            title="Find payees whose imports will not resolve to them again"
          >
            <Sparkles />
            Needs a rule
          </Button>
          <Button variant="outline" size="sm" onClick={() => importInputRef.current?.click()} title="Import CSV">
            <Download />
            Import
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportCsv} title="Export CSV">
            <Upload />
            Export
          </Button>
          <Button size="sm" onClick={openNewRule}>
            <Plus />
            Add Rule
          </Button>
        </>
      }
    >
      <RulesTable
        onEdit={openEditRule}
        onMerge={(ids) => setMergeRuleIds(ids)}
        payeeId={payeeIdFilter}
        categoryId={categoryIdFilter}
        accountId={accountIdFilter}
      />

      <RuleDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        ruleId={editingRuleId}
      />

      <MergeRulesDialog
        open={mergeRuleIds.length >= 2}
        onOpenChange={handleMergeOpenChange}
        ruleIds={mergeRuleIds}
        defaultDeleteOriginals={mergeDefaultDeleteOriginals}
        onConfirmed={handleMergeConfirmed}
      />

      <GeneraliseRuleDialog
        open={generaliseRuleId !== null}
        onOpenChange={handleGeneraliseOpenChange}
        ruleId={generaliseRuleId}
        onConfirmed={handleGeneraliseConfirmed}
      />

      <RulesImportResultDialog
        open={importResult !== null}
        onOpenChange={(open) => { if (!open) setImportResult(null); }}
        imported={importResult?.imported ?? 0}
        skipped={importResult?.skipped ?? 0}
        skipReasons={importResult?.skipReasons ?? []}
      />
    </PageLayout>
  );
}
