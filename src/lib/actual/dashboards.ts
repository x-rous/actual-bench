import type { DashboardWrites } from "@/lib/ai/dashboard";
import { generateId } from "@/lib/uuid";
import type { ActualApiRuntime } from "./runtime/types";

/** Writes to the dashboards of Actual's Reports page (Actual 26.12+). Only a Direct connection can: the HTTP API server has no way to. */
export function dashboardWrites(runtime: () => Promise<ActualApiRuntime>): DashboardWrites {
  const api = async () => {
    const { createDashboardPage, renameDashboardPage, deleteDashboardPage, addDashboardWidget, updateDashboardWidget, removeDashboardWidget } = await runtime();
    if (!createDashboardPage || !renameDashboardPage || !deleteDashboardPage || !addDashboardWidget || !updateDashboardWidget || !removeDashboardWidget) throw new Error("This version of Actual cannot change dashboards from outside.");
    return { createDashboardPage, renameDashboardPage, deleteDashboardPage, addDashboardWidget, updateDashboardWidget, removeDashboardWidget };
  };
  return {
    createPage: async (name) => (await api()).createDashboardPage(name),
    renamePage: async (id, name) => (await api()).renameDashboardPage(id, name),
    deletePage: async (id) => (await api()).deleteDashboardPage(id),
    // Actual does not say which id a new card got, so it is given one.
    addCard: async ({ dashboardId, ...card }) => { const id = generateId(); await (await api()).addDashboardWidget({ ...card, id, dashboard_page_id: dashboardId }); return id; },
    updateCard: async (id, patch) => (await api()).updateDashboardWidget({ id, ...patch }),
    removeCard: async (id) => (await api()).removeDashboardWidget(id),
  };
}
