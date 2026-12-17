/**
 * Settles, with the user, the ledger rows the investment figures cannot read
 * on their own (v2.24, lib/domain/flow-review.ts): money in or out of an
 * investment account without a counterpart, a securities movement of an
 * unknown kind, and sale credits with no Sale behind them (sales from before
 * the sync recorded them), whose cost basis only the broker's app shows.
 *
 * Nothing is written without --apply, and --apply asks to type "apply" unless
 * --yes is given. Every write is in AuditLog ("flows.reclassify", one batch
 * id per run), which is what --revert reads to undo the last batch. Needs
 * `tsx`, a devDependency: run it from a dev checkout with DATABASE_URL
 * pointing at the instance's database.
 *
 *   pnpm exec tsx scripts/reclassify-flows.ts                        # list what needs an answer
 *   pnpm exec tsx scripts/reclassify-flows.ts --template answers.json # write an answer file to fill in
 *   pnpm exec tsx scripts/reclassify-flows.ts --answers answers.json  # show what those answers would write
 *   pnpm exec tsx scripts/reclassify-flows.ts --ask                   # answer one by one in the terminal
 *   ... --apply [--yes]                                               # write it
 *   pnpm exec tsx scripts/reclassify-flows.ts --revert [--apply]      # undo the last batch written
 *   --user <username>                                                 # one user's accounts only
 *
 * Answer file: { "<transaction id>": { "kind": "EXTERNAL_DEPOSIT" } | { "skip": true }
 *   | { "account": "<investment account id>", "costBasis": "1234.56", "quantity": "12", "ticker": "IE00..." } }
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { prisma } from "@/lib/db/prisma";
import { FLOW_KINDS } from "@/lib/domain/flows";
import { planReview, reviewFlows, type ReviewAnswer, type ReviewItem, type ReviewPlan } from "@/lib/domain/flow-review";

const ACTION = "flows.reclassify";
const REVERT_ACTION = "flows.reclassify.revert";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const euros = (cents: bigint) => `${(Number(cents) / 100).toFixed(2)} EUR`;
const day = (d: Date) => d.toISOString().slice(0, 10);

async function load() {
  const username = option("--user");
  const user = username ? await prisma.user.findUnique({ where: { username }, select: { id: true } }) : null;
  if (username && !user) throw new Error(`No user named ${username}.`);
  const accounts = await prisma.account.findMany({
    where: user ? { userId: user.id } : {},
    select: { id: true, name: true, type: true, investmentSubtype: true, institutionId: true, userId: true },
  });
  const ids = accounts.map((a) => a.id);
  const [transactions, sales] = await Promise.all([
    prisma.transaction.findMany({
      where: { accountId: { in: ids } },
      select: {
        id: true, accountId: true, date: true, label: true, amountCents: true, isSecuritiesMovement: true,
        isInternalTransfer: true, internalTransferPairId: true, sourceEventType: true, flowKindOverride: true,
      },
    }),
    prisma.sale.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, date: true, transactionId: true, estimated: true } }),
  ]);
  return { accounts, items: reviewFlows(transactions, accounts, sales) };
}

function describe(item: ReviewItem, accountName: (id: string) => string): string {
  const head = `${item.tx.id}  ${day(item.tx.date)}  ${euros(item.tx.amountCents).padStart(14)}  ${accountName(item.tx.accountId)}  "${item.tx.label}"`;
  if (item.type === "FLOW") return `${head}\n    ${item.reason}: read as ${item.proposed}. Kinds: ${FLOW_KINDS.join(", ")}`;
  const options = item.candidates.map((c) => `${c.id} (${c.name})`).join(", ") || "none: no investment account at this broker";
  return `${head}\n    sale of "${item.instrument}" without its cost basis. Sold from: ${options}`;
}

function template(items: readonly ReviewItem[]): Record<string, ReviewAnswer> {
  return Object.fromEntries(
    items.map((item) => [
      item.tx.id,
      item.type === "FLOW" ? { kind: item.proposed } : { account: item.candidates[0]?.id ?? "", costBasis: "", quantity: "" },
    ]),
  );
}

async function ask(items: readonly ReviewItem[], accountName: (id: string) => string): Promise<Record<string, ReviewAnswer>> {
  const rl = createInterface({ input: stdin, output: stdout });
  const answers: Record<string, ReviewAnswer> = {};
  try {
    for (const item of items) {
      console.log(`\n${describe(item, accountName)}`);
      if (item.type === "FLOW") {
        const kind = (await rl.question(`  kind [Enter = ${item.proposed}, s = skip]: `)).trim().toUpperCase();
        answers[item.tx.id] = kind === "S" ? { skip: true } : { kind: kind || item.proposed };
        continue;
      }
      const account = (await rl.question(`  sold from [Enter = ${item.candidates[0]?.id ?? "skip"}, s = skip]: `)).trim();
      if (account.toLowerCase() === "s" || (!account && !item.candidates[0])) {
        answers[item.tx.id] = { skip: true };
        continue;
      }
      const costBasis = (await rl.question("  cost basis of what was sold (EUR, e.g. 1234.56): ")).trim();
      const quantity = (await rl.question("  quantity sold [Enter = unknown]: ")).trim();
      answers[item.tx.id] = { account: account || item.candidates[0].id, costBasis, quantity };
    }
  } finally {
    rl.close();
  }
  return answers;
}

function printPlan(plan: ReviewPlan) {
  console.log(`\nWould write ${plan.overrides.length} kind(s) and ${plan.sales.length} sale(s):`);
  for (const o of plan.overrides) console.log(`  ${o.transactionId} -> ${o.kind}`);
  for (const s of plan.sales) {
    console.log(`  Sale ${s.name} on ${s.accountId}, ${day(s.date)}: proceeds ${euros(s.proceedsCents)}, cost ${euros(s.costBasisCents)}, gain ${euros(s.proceedsCents - s.costBasisCents)}`);
  }
  for (const e of plan.errors) console.log(`  ERROR ${e}`);
}

async function confirmed(): Promise<boolean> {
  if (flag("--yes")) return true;
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question('\nType "apply" to write it: ')).trim() === "apply";
  } finally {
    rl.close();
  }
}

async function apply(plan: ReviewPlan) {
  const batch = randomUUID();
  await prisma.$transaction(async (tx) => {
    for (const o of plan.overrides) {
      const before = await tx.transaction.findUniqueOrThrow({ where: { id: o.transactionId }, select: { flowKindOverride: true } });
      await tx.transaction.update({ where: { id: o.transactionId }, data: { flowKindOverride: o.kind } });
      await tx.auditLog.create({
        data: { action: ACTION, actorLabel: "reclassify-flows", targetType: "Transaction", targetId: o.transactionId, detail: JSON.stringify({ batch, previous: before.flowKindOverride, kind: o.kind }) },
      });
    }
    for (const s of plan.sales) {
      const sale = await tx.sale.create({ data: { ...s, source: "MANUAL", estimated: false } });
      await tx.auditLog.create({
        data: { action: ACTION, actorLabel: "reclassify-flows", targetType: "Sale", targetId: sale.id, detail: JSON.stringify({ batch, transactionId: s.transactionId }) },
      });
    }
  });
  console.log(`Written, batch ${batch}. Undo with --revert --apply. Reload the app's pages to see it.`);
}

async function revert() {
  const reverted = new Set((await prisma.auditLog.findMany({ where: { action: REVERT_ACTION }, select: { targetId: true } })).map((r) => r.targetId));
  const entries = await prisma.auditLog.findMany({ where: { action: ACTION }, orderBy: { createdAt: "desc" } });
  const batchOf = (detail: string | null) => (JSON.parse(detail ?? "{}") as { batch?: string }).batch;
  const batch = entries.map((e) => batchOf(e.detail)).find((b) => b && !reverted.has(b));
  if (!batch) {
    console.log("No batch left to undo.");
    return;
  }
  const mine = entries.filter((e) => batchOf(e.detail) === batch);
  console.log(`Batch ${batch}: ${mine.length} write(s) to undo.`);
  for (const e of mine) console.log(`  ${e.targetType} ${e.targetId}`);
  if (!flag("--apply")) {
    console.log("Dry run: add --apply to undo it.");
    return;
  }
  if (!(await confirmed())) return console.log("Nothing undone.");
  await prisma.$transaction(async (tx) => {
    for (const e of mine) {
      if (e.targetType === "Sale" && e.targetId) await tx.sale.deleteMany({ where: { id: e.targetId } });
      if (e.targetType === "Transaction" && e.targetId) {
        const { previous } = JSON.parse(e.detail ?? "{}") as { previous: (typeof FLOW_KINDS)[number] | null };
        await tx.transaction.updateMany({ where: { id: e.targetId }, data: { flowKindOverride: previous ?? null } });
      }
    }
    await tx.auditLog.create({ data: { action: REVERT_ACTION, actorLabel: "reclassify-flows", targetType: "batch", targetId: batch } });
  });
  console.log("Undone.");
}

async function main() {
  if (flag("--revert")) return revert();
  const { accounts, items } = await load();
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const accountName = (id: string) => names.get(id) ?? id;
  const flows = items.filter((i) => i.type === "FLOW").length;
  console.log(`${items.length} row(s) to review: ${flows} of unclear kind, ${items.length - flows} sale(s) without a cost basis.`);
  if (items.length === 0) return;

  const templatePath = option("--template");
  if (templatePath) {
    writeFileSync(templatePath, `${JSON.stringify(template(items), null, 2)}\n`);
    console.log(`Answer file written to ${templatePath}: fill in each cost basis, then run with --answers ${templatePath}.`);
    return;
  }
  const answersPath = option("--answers");
  let answers: Record<string, ReviewAnswer>;
  if (answersPath) answers = JSON.parse(readFileSync(answersPath, "utf8")) as Record<string, ReviewAnswer>;
  else if (flag("--ask")) answers = await ask(items, accountName);
  else {
    for (const item of items) console.log(`\n${describe(item, accountName)}`);
    console.log("\nNothing written. Answer with --ask, or --template then --answers.");
    return;
  }

  const plan = planReview(items, answers);
  printPlan(plan);
  if (plan.errors.length > 0) return console.log("\nNothing written: fix the errors above first.");
  if (!flag("--apply")) return console.log("\nDry run: add --apply to write it.");
  if (plan.overrides.length + plan.sales.length === 0) return;
  if (await confirmed()) await apply(plan);
  else console.log("Nothing written.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
