#!/usr/bin/env node
/**
 * Capture the guide-page screenshots that need the demo's own Bench data.
 *
 *   node docs-site/scripts/capture-guides.mjs              # everything
 *   node docs-site/scripts/capture-guides.mjs loans cards  # named groups
 *
 * Groups: insights, budget, loans, cards, assets, cashflow, payee-cleanup, close.
 *
 * capture-pages.mjs photographs the rest of the app. These pages read what
 * Bench itself stores about the demo household (loan terms, card statements,
 * registered assets), so they need the demo's Bench data: the public demo, or a
 * local seed (BENCH_URL, see docs/screenshots.md). How and why is in
 * demo-capture.mjs.
 *
 * Each shot is cropped to the part of the page that shows the function: the
 * sidebar and top bar stay out, and a dialog is photographed on its own.
 *
 * The "cashflow" group creates a plan in the shared demo, photographs it and
 * deletes it again. The "close" group closes a month, so it only runs against a
 * local seed.
 *
 * Requires Playwright's Chromium (`npx playwright install chromium-headless-shell`).
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  belowChrome,
  closeDialog,
  groupsWanted,
  isLocal,
  nav,
  openCockpitMonth,
  openDemo,
  openMonthTransactions,
  openMonthVariance,
  openNewPlanDialog,
  scrollMain,
  shooter,
  storyMonth,
  tab,
  withTemporaryCashPlan,
} from "./demo-capture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "src", "assets", "screenshots", "user-guide");
const want = groupsWanted();
const { shoot, element } = await shooter(outDir);
const { browser, page } = await openDemo();
const dialog = () => page.locator('[role="dialog"]').first();
const failures = [];

/** One shot; a failure is reported and the run carries on with the next. */
async function step(name, work) {
  try {
    await work();
  } catch (error) {
    console.log(`FAILED   ${name}: ${String(error?.message ?? error).split("\n")[0]}`);
    failures.push(name);
    await closeDialog(page);
  }
}

async function openRow(label) {
  await page.getByText(label, { exact: true }).first().click();
  await page.waitForTimeout(9000);
}

try {
  if (want("insights")) {
    await nav(page, "Financial Insights", 0);
    await page.getByText("Net worth", { exact: true }).first().waitFor({ timeout: 300000 });
    await page.waitForTimeout(8000);
    await step("fi-summary", () => shoot(page, "fi-summary", belowChrome(667)));
    await step("fi-simulate", async () => {
      await page.getByRole("button", { name: "Simulate" }).click();
      await page.waitForTimeout(3000);
      await element(dialog(), "fi-simulate");
      await closeDialog(page);
    });
    await step("fi-drilldown", async () => {
      // The money spent under Money kept, whatever the demo's figure is today.
      await page.getByRole("button", { name: /^Money spent .*Show the transactions$/ }).first().click();
      await page.waitForTimeout(4000);
      await element(dialog(), "fi-drilldown");
      await closeDialog(page);
    });
    const tabs = [
      ["Money in & out", "fi-money-in-out", 1020],
      ["Income", "fi-income", 960],
      ["Spending", "fi-spending", 1032],
      ["My budget", "fi-my-budget", 842],
      ["Investments", "fi-investments", 624],
      ["Property & assets", "fi-property", 978],
      ["Loans & cards", "fi-loans-cards", 680],
      ["Statements", "fi-statements", 868],
    ];
    for (const [label, name, height] of tabs) {
      await step(name, async () => {
        await tab(page, label, 8000);
        await scrollMain(page, 0);
        await shoot(page, name, belowChrome(height));
      });
    }
  }

  if (want("budget")) {
    // Budget Cockpit's drill-throughs, on the month with most to explain: the
    // Envelope budget's Variance Drivers reads balances, the Tracking budget's
    // reads the plan, and Spending Analysis is shown from Tracking.
    const month = storyMonth();
    await step("budget-variance-envelope", async () => {
      await openCockpitMonth(page, month);
      await openMonthVariance(page, month, "Envelope");
      await element(dialog(), "budget-variance-envelope");
      await closeDialog(page);
    });
    const tracking = await openDemo("Tracking");
    const trackingDialog = () => tracking.page.locator('[role="dialog"]').first();
    try {
      await step("budget-spending-analysis", async () => {
        await openCockpitMonth(tracking.page, month);
        await openMonthTransactions(tracking.page, month);
        await element(trackingDialog(), "budget-spending-analysis");
        await closeDialog(tracking.page);
      });
      await step("budget-variance-tracking", async () => {
        await openMonthVariance(tracking.page, month, "Tracking");
        await element(trackingDialog(), "budget-variance-tracking");
      });
    } finally {
      await tracking.browser.close();
    }
  }

  if (want("loans")) {
    await nav(page, "Loans", 7000);
    await step("loans-overview", () => shoot(page, "loans-overview", belowChrome(612)));
    await openRow("Home Mortgage");
    const tabs = [
      ["Terms & Schedule", "loan-terms", 1032],
      ["Link to Actual", "loan-link", 1032],
      ["Repayments", "loan-repayments", 712],
      ["Loan Ledger", "loan-ledger", 710],
      ["Linked Assets", "loan-linked-assets", 290],
    ];
    for (const [label, name, height] of tabs) {
      await step(name, async () => {
        await tab(page, label, 6000);
        await shoot(page, name, belowChrome(height));
      });
    }
  }

  if (want("cards")) {
    await nav(page, "Credit Cards");
    await step("cards-all", () => shoot(page, "cards-all", belowChrome(340)));
    await step("cards-payoff-plan", async () => {
      await page.getByRole("button", { name: "Payoff plan" }).first().click();
      await page.waitForTimeout(3000);
      await shoot(page, "cards-payoff-plan", belowChrome(570));
      await page.getByRole("button", { name: "Payoff plan" }).first().click();
      await page.waitForTimeout(1000);
    });
    await openRow("Everyday Rewards Card");
    await step("card-overview", () => shoot(page, "card-overview", belowChrome(920)));
    await step("card-statements", async () => {
      await tab(page, "Statements", 6000);
      await shoot(page, "card-statements", belowChrome(335));
    });
    await step("card-statement-review", async () => {
      // Review opens as a page of its own; its back button returns to Statements.
      await page.getByRole("button", { name: "Review", exact: true }).nth(1).click();
      await page.waitForTimeout(6000);
      await shoot(page, "card-statement-review", belowChrome(560));
      await page.getByRole("button", { name: "Statements" }).first().click();
      await page.waitForTimeout(4000);
    });
    await step("card-payments", async () => {
      await tab(page, "Payments", 6000);
      await shoot(page, "card-payments", belowChrome(282));
    });
    await step("card-activity", async () => {
      await tab(page, "Activity", 6000);
      await shoot(page, "card-activity", belowChrome(560));
    });
    await nav(page, "Credit Cards");
    await openRow("Everyday Installments Card");
    await step("card-instalment-plans", async () => {
      await tab(page, "Instalment Plans", 6000);
      await shoot(page, "card-instalment-plans", belowChrome(220));
    });
  }

  if (want("assets")) {
    await nav(page, "Assets");
    await step("assets-registry", () => shoot(page, "assets-registry", belowChrome(395)));
    await openRow("Investment Property");
    await step("asset-overview", () => shoot(page, "asset-overview", belowChrome(1032)));
    await step("asset-income-expenses", async () => {
      await tab(page, "Income & Expenses", 6000);
      await shoot(page, "asset-income-expenses", belowChrome(720));
    });
    await nav(page, "Assets");
    await openRow("Family Home");
    await step("asset-ledger", async () => {
      await tab(page, "Asset Ledger", 6000);
      await shoot(page, "asset-ledger", belowChrome(560));
    });
    await step("asset-linked-loans", async () => {
      await tab(page, "Linked Loans", 6000);
      await shoot(page, "asset-linked-loans", belowChrome(335));
    });
  }

  if (want("cashflow")) {
    await step("cashflow-new-plan", async () => {
      await nav(page, "Cashflow Planning", 10000);
      await openNewPlanDialog(page);
      // The create button reads the loan schedules first; wait until it is ready.
      await dialog().getByRole("button", { name: /^Create/ }).last().waitFor({ timeout: 120000 });
      await page.waitForTimeout(1500);
      await element(dialog(), "cashflow-new-plan");
      await closeDialog(page);
    });
    await step("cashflow-plan", () =>
      withTemporaryCashPlan(page, async () => {
        await shoot(page, "cashflow-plan", belowChrome(1032));
        await page.getByRole("button", { name: "Plan settings" }).first().click();
        await page.waitForTimeout(3000);
        await element(dialog(), "cashflow-settings");
        await closeDialog(page);
      })
    );
  }

  if (want("payee-cleanup")) {
    await nav(page, "Payee Cleanup", 15000);
    await step("payee-cleanup", () => shoot(page, "payee-cleanup", belowChrome(342, 1880)));
    await step("payee-cleanup-reasoning", async () => {
      await page.getByRole("button", { name: /Reasoning/ }).first().click();
      await page.waitForTimeout(2000);
      await shoot(page, "payee-cleanup-reasoning", belowChrome(430, 1880));
    });
    await step("payee-cleanup-needs-rule", async () => {
      await page.getByRole("button", { name: /Payees needing rules/ }).click();
      await page.waitForTimeout(5000);
      await shoot(page, "payee-cleanup-needs-rule", belowChrome(560, 1880));
    });
    await step("payee-cleanup-unused", async () => {
      await page.getByRole("button", { name: /Unused payees/ }).click();
      await page.waitForTimeout(5000);
      await shoot(page, "payee-cleanup-unused", belowChrome(505, 1880));
    });
  }
  if (want("close") && !isLocal()) console.log("skipped  close: it closes a month, so it needs a local seed (BENCH_URL)");
  else if (want("close")) {
    await nav(page, "Monthly Close", 9000);
    const line = (name) => page.getByRole("navigation", { name: "Monthly checklist" }).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
    // The seed ends in 2026, and the page opens with the month before today.
    const months = page.getByRole("region", { name: "Months" });
    while (Number((await months.innerText()).match(/20\d\d/)[0]) > 2026) await months.getByRole("button", { name: "Previous year" }).click();
    await months.getByRole("button", { name: /^Oct/ }).click();
    await page.waitForTimeout(9000);
    const part = (name) => page.getByRole("region", { name, exact: true });
    await step("monthly-close-settings", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await part("General").getByText("On a specific day of the week after a date").click();
      await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^Accounts/ }).click();
      await page.getByRole("button", { name: "Require reconciliation for all bank accounts" }).click();
      await page.mouse.move(0, 0);
      await shoot(page, "monthly-close-settings", belowChrome(640));
      await page.getByRole("button", { name: "Save settings" }).click();
      await line("Account balances").waitFor();
      await page.waitForTimeout(5000);
    });
    await step("monthly-close-tasks", async () => {
      const editor = part("Add task");
      const pick = async (label, option) => {
        await editor.getByLabel(label, { exact: true }).click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };
      const add = async (name, fill) => {
        await page.getByRole("button", { name: "Add task" }).click();
        await fill?.();
        await editor.getByLabel("Name", { exact: true }).fill(name);
      };
      const save = async () => {
        await editor.getByRole("button", { name: "Save task" }).click();
        await editor.waitFor({ state: "hidden" });
      };
      await line("Custom tasks").click();
      await add("Pay the rewards card", async () => {
        await editor.getByText("Match a transaction", { exact: true }).click();
        await pick("Account at the other end of a transfer", "Everyday Rewards Card");
        await pick("Due day", "Day 25");
      });
      await save();
      await add("Pay the mortgage", async () => {
        await editor.getByText("Match a transaction", { exact: true }).click();
        await pick("Condition value", "Oak Street Mortgage");
        await pick("Due day", "Day 3");
      });
      await editor.getByRole("button", { name: "Test rule" }).click();
      await editor.getByText(/Match found|Needs review|No match/).waitFor();
      // Tall enough for the whole editor: what is stuck to an edge would cover the rest.
      const size = page.viewportSize();
      await page.setViewportSize({ width: size.width, height: 1400 });
      await element(editor, "monthly-close-task-rule");
      await page.setViewportSize(size);
      await save();
      await add("File the receipts");
      await save();
      await page.waitForTimeout(5000);
      await page.getByRole("checkbox", { name: "Done: File the receipts" }).click();
      await part("Custom tasks").getByRole("button", { name: "Pay the rewards card", exact: true }).click();
      await page.waitForTimeout(1500);
      await page.mouse.move(0, 0);
      await element(part("Custom tasks"), "monthly-close-tasks");
    });
    await step("monthly-close-balances", async () => {
      await line("Account balances").click();
      // One account that agrees with the bank, and one that does not.
      const fields = page.getByRole("textbox", { name: /^Bank closing balance/ });
      for (const [index, off] of [[0, 0], [1, 25]]) {
        const row = page.getByRole("row").filter({ has: page.getByRole("textbox") }).nth(index);
        const actual = Number((await row.innerText()).match(/-?[\d,]+\.\d{2}/)[0].replace(/,/g, ""));
        await fields.nth(index).fill((actual - off).toFixed(2));
        await fields.nth(index).press("Enter");
        await page.waitForTimeout(1500);
      }
      await page.mouse.move(0, 0);
      await element(part("Account balances"), "monthly-close-balances");
    });
    await step("monthly-close", async () => {
      await page.getByRole("navigation", { name: "Monthly checklist" }).getByRole("button", { name: /^Overview/ }).click();
      await page.mouse.move(0, 0);
      await shoot(page, "monthly-close", belowChrome(640));
    });
    await step("monthly-close-cards", async () => {
      await line("Credit cards").click();
      await element(part("Credit cards"), "monthly-close-cards");
    });
    await step("monthly-close-budget", async () => {
      await line("Budget review").click();
      await shoot(page, "monthly-close-budget", belowChrome(760));
    });
    await step("monthly-close-confirm", async () => {
      await page.getByRole("button", { name: "Close month" }).click();
      const accept = dialog().getByRole("checkbox", { name: "Accept what is still open" });
      await accept.click({ timeout: 60000 });
      await dialog().getByRole("textbox").fill("Bank interest arrives next week");
      await page.waitForTimeout(500);
      await element(dialog(), "monthly-close-confirm");
      await page.getByRole("button", { name: "Confirm close" }).click();
      await page.getByText("as recorded at close").waitFor({ timeout: 60000 });
      await page.waitForTimeout(3000);
      await shoot(page, "monthly-close-closed", belowChrome(640));
    });
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.log(`\n${failures.length} shot(s) failed: ${failures.join(", ")}`);
  process.exitCode = 1;
}
