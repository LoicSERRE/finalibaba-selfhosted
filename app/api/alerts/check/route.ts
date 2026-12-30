import { NextRequest, NextResponse } from "next/server";
import { isInternalRequest } from "@/lib/services/internal-auth";
import { prisma } from "@/lib/db/prisma";
import { baseAccountIds } from "@/lib/auth-context";
import type { UserSettingsModel } from "@/app/generated/prisma/models";
import { localeToIntl } from "@/lib/utils/format";
import { computePortfolio } from "@/lib/services/net-worth";
import { calcCurrentCapital, hasLoanParams, isBankReportedLoan } from "@/lib/domain/loan";
import { evaluateNetWorthAlert, isLoanNearlyPaidOff } from "@/lib/domain/alerts";
import { dispatchAlert } from "@/lib/services/notifications";
import { checkSyncFailures, checkSectorDataHealth } from "@/lib/services/alerts/sync-failures";
import { checkCustomAlertRules } from "@/lib/services/alerts/custom-rules";
import { checkPriceIncreaseAlerts } from "@/lib/services/alerts/price-increases";
import { baseSymbol } from "@/lib/utils/base-currency";

/**
 * Called by sync/main.py at the end of every automatic 4h run, never on a
 * "Sync now" click. No browser session on that path, so this route is out of
 * proxy.ts's matcher and gates itself on the internal bearer token
 * (lib/services/internal-auth.ts).
 */

async function checkNetWorthAlert(settings: UserSettingsModel, accountIds: string[]): Promise<boolean> {
  if (settings.netWorthAlertThresholdCents === null) return false;

  // The same net worth as the person's dashboard, company shares included.
  const { result } = await computePortfolio({
    accountIds,
    shareholderId: settings.userId,
    intlLocale: localeToIntl("fr"),
    now: new Date(),
  });
  const { netWorth } = result;

  const { shouldFire, isAbove } = evaluateNetWorthAlert(
    netWorth,
    settings.netWorthAlertThresholdCents,
    settings.netWorthAlertLastAbove
  );

  if (shouldFire) {
    const thresholdEuros = Number(settings.netWorthAlertThresholdCents) / 100;
    const netWorthEuros = Number(netWorth) / 100;
    await dispatchAlert(
      settings,
      isAbove ? "Patrimoine net : seuil dépassé" : "Patrimoine net : passé sous le seuil",
      `Ton patrimoine net est ${isAbove ? "passé au-dessus" : "passé en dessous"} de ${thresholdEuros.toLocaleString("fr-FR")} ${baseSymbol()} (actuellement ${netWorthEuros.toLocaleString("fr-FR")} ${baseSymbol()}).`
    );
  }

  if (isAbove !== settings.netWorthAlertLastAbove) {
    await prisma.userSettings.update({
      where: { userId: settings.userId },
      data: { netWorthAlertLastAbove: isAbove },
    });
  }

  return shouldFire;
}

async function checkLoanAlerts(settings: UserSettingsModel, accountIds: string[]): Promise<string[]> {
  if (!settings.loanAlertsEnabled) return [];

  const fired: string[] = [];
  const loanAccounts = await prisma.account.findMany({
    where: { id: { in: accountIds }, type: "LOAN", loanPaidOffAlertSent: false },
  });

  for (const account of loanAccounts) {
    // A loan its bank reports: the bank's remaining capital against the
    // amount borrowed, never a schedule (v2.19.2). Otherwise the schedule.
    let remaining: bigint;
    if (isBankReportedLoan(account)) {
      if (account.liabilityCents === null || account.loanAmountCents === null) continue;
      remaining = account.liabilityCents;
    } else {
      if (!hasLoanParams(account)) continue;
      remaining = calcCurrentCapital({ ...account, loanDeferralMonths: account.loanDeferralMonths ?? 0 });
    }
    if (account.loanAmountCents === null || !isLoanNearlyPaidOff(remaining, account.loanAmountCents)) continue;

    await dispatchAlert(
      settings,
      "Prêt bientôt remboursé",
      `Le prêt "${account.name}" est presque remboursé (${(Number(remaining) / 100).toLocaleString("fr-FR")} ${baseSymbol()} restants).`
    );
    await prisma.account.update({
      where: { id: account.id },
      data: { loanPaidOffAlertSent: true },
    });
    fired.push(account.id);
  }

  return fired;
}


/** Every check for one user: thresholds, channels and figures are all theirs. */
async function checkUser(userId: string): Promise<string[]> {
  const [settings, accountIds] = await Promise.all([
    prisma.userSettings.upsert({
      where: { userId },
      create: { userId },
      update: {},
    }),
    baseAccountIds(userId),
  ]);

  const netWorthFired = await checkNetWorthAlert(settings, accountIds);
  const loansFired = await checkLoanAlerts(settings, accountIds);
  const syncFailuresFired = await checkSyncFailures(settings);
  const sectorDataFired = await checkSectorDataHealth(settings);
  const customRulesFired = await checkCustomAlertRules(settings, accountIds);
  const pricesFired = await checkPriceIncreaseAlerts(settings, accountIds);

  return [
    ...(netWorthFired ? ["net_worth_threshold"] : []),
    ...loansFired.map((id) => `loan_nearly_paid_off:${id}`),
    ...syncFailuresFired.map((source) => `sync_failure:${source}`),
    ...sectorDataFired.map((source) => `sync_failure:${source}`),
    ...customRulesFired,
    ...pricesFired.map((id) => `price_increase:${id}`),
  ];
}

export async function POST(req: NextRequest) {
  if (!isInternalRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // One evaluation pass per user (v2.0). Everything this route reads is
  // per-user now - the thresholds and channel config on UserSettings, the
  // AlertRule rows, the (userId, source) sync-failure dedup state - and
  // every figure it computes has to come from that user's own accounts, or
  // an alert would quote a net worth its recipient can't see anywhere in
  // their own app. In mono mode this loops exactly once, over the owner.
  //
  // baseAccountIds (own + co-owned), never viewAccountIds: a portfolio
  // merely granted to someone for reading must not start generating alerts
  // in their name, and must stop being visible the moment it's revoked -
  // which a notification already sent never could.
  const users = await prisma.user.findMany({ select: { id: true } });
  const fired: string[] = [];

  for (const user of users) {
    // One user's unusable data must not cost everybody after them their alerts.
    try {
      fired.push(...(await checkUser(user.id)));
    } catch (e) {
      console.error(`[alerts] check failed for user ${user.id}:`, e);
    }
  }

  return NextResponse.json({ ok: true, fired });
}
