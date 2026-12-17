"use client";

import { useState, useTransition } from "react";
import { Plus } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { createAccount } from "@/lib/actions/accounts";
import { FR_PFU_TOTAL_RATE, FR_SOCIAL_LEVIES_RATE } from "@/lib/domain/tax-locale";
import { ACCOUNT_CURRENCIES, currencyAllowedFor } from "@/lib/domain/currency";
import { baseCurrency } from "@/lib/utils/base-currency";
import { useTranslations } from "next-intl";


// These suggestions are French-specific (PEA/CTO), independent of the
// broader country-preset system in tax-locale.ts - see that module's own
// FR_SOCIAL_LEVIES_RATE/FR_PFU_TOTAL_RATE comment for why the rate needs to
// stay a single source of truth rather than a copied literal.
const PEA_SUGGESTED_RATE_PCT = (FR_SOCIAL_LEVIES_RATE * 100).toFixed(1);
const CTO_CRYPTO_SUGGESTED_RATE_PCT = (FR_PFU_TOTAL_RATE * 100).toFixed(1);

export function AddAccountDialog({
  institutions,
  defaultType,
  companyId,
}: Readonly<{
  institutions: { id: string; name: string }[];
  defaultType?: string;
  companyId?: string;
}>) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState(defaultType ?? "CHECKING");
  const [subtype, setSubtype] = useState("");
  const [taxTreatment, setTaxTreatment] = useState("TAXABLE");
  const [taxRatePct, setTaxRatePct] = useState(CTO_CRYPTO_SUGGESTED_RATE_PCT);
  const [currency, setCurrency] = useState<string>(baseCurrency);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const t = useTranslations("addAccount");
  const tc = useTranslations("common");

  const isRealEstate = type === "REAL_ESTATE";
  const isAutomobile = type === "AUTOMOBILE";
  const isManualValue = isRealEstate || isAutomobile;
  const isInvestment = type === "INVESTMENT" || type === "CRYPTO";
  const isPEACTO = type === "INVESTMENT";
  const hasCurrency = currencyAllowedFor(type);
  const shownCurrency = hasCurrency ? currency : baseCurrency();

  function handleTypeChange(newType: string) {
    setType(newType);
    if (newType === "CRYPTO") setTaxRatePct(CTO_CRYPTO_SUGGESTED_RATE_PCT);
  }

  function handleSubtypeChange(newSubtype: string) {
    setSubtype(newSubtype);
    setTaxRatePct(newSubtype === "PEA" ? PEA_SUGGESTED_RATE_PCT : CTO_CRYPTO_SUGGESTED_RATE_PCT);
  }

  const ACCOUNT_TYPES = [
    { value: "CHECKING", label: t("typeChecking") },
    { value: "SAVINGS", label: t("typeSavings") },
    { value: "INVESTMENT", label: t("typeInvestment") },
    { value: "CRYPTO", label: t("typeCrypto") },
    { value: "MEAL_VOUCHER", label: t("typeMealVoucher") },
    { value: "EMPLOYEE_SAVINGS", label: t("typeEmployeeSavings") },
    { value: "REAL_ESTATE", label: t("typeRealEstate") },
    { value: "AUTOMOBILE", label: t("typeAutomobile") },
  ];

  function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await createAccount(fd);
      if (!result.ok) {
        setError(result.error === "rate_unavailable" ? t("rateUnavailable", { currency: shownCurrency, base: baseCurrency() }) : tc("unexpectedError"));
        return;
      }
      setOpen(false);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t("title")}
      trigger={
        <Button aria-label={t("trigger")}>
          <Plus size={14} aria-hidden="true" />
          <span className="sr-only sm:not-sr-only" aria-hidden="true">{t("trigger")}</span>
        </Button>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* In a company's scope: the account is the company's. The server checks
            the viewer manages it (companyForNewAccount). */}
        {companyId && <input type="hidden" name="companyId" value={companyId} />}
        <Select
          label={t("type")}
          name="type"
          value={type}
          onChange={(e) => handleTypeChange(e.target.value)}
          options={ACCOUNT_TYPES}
        />
        <Select
          label={t("institution")}
          name="institutionId"
          options={
            institutions.length
              ? institutions.map((i) => ({ value: i.id, label: i.name }))
              : [{ value: "", label: t("noInstitution") }]
          }
          disabled={!institutions.length}
        />
        <Input
          label={t("name")}
          name="name"
          placeholder={isAutomobile ? "Tesla Model 3" : isRealEstate ? "Résidence principale" : "Livret A"}
          required
        />
        {hasCurrency && (
          <Select
            label={t("currency")}
            name="currency"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            options={ACCOUNT_CURRENCIES.map((code) => ({ value: code, label: code }))}
          />
        )}
        {!isInvestment && (
          <Input
            label={isManualValue ? t("estimatedValue") : t("balanceIn", { currency: shownCurrency })}
            name="initialBalance"
            type="number"
            step="0.01"
            // A fiat balance can legitimately be negative: this app models an
            // overdraft as a first-class state (AlertRule's ACCOUNT_OVERDRAFT
            // kind exists for exactly that), so blocking the entry contradicts
            // a shipped feature. The floor still applies to a manual valuation,
            // where a negative estate/vehicle value is meaningless.
            min={isManualValue ? "0" : undefined}
            placeholder="0.00"
          />
        )}
        {isManualValue && (
          <Input
            label={isAutomobile ? t("autoLiability") : t("mortgage")}
            name="liability"
            type="number"
            step="0.01"
            min="0"
            placeholder="0.00"
          />
        )}
        {isPEACTO && (
          <Select
            label={t("subtype")}
            name="investmentSubtype"
            value={subtype}
            onChange={(e) => handleSubtypeChange(e.target.value)}
            options={[
              { value: "", label: t("noSubtype") },
              { value: "PEA", label: t("peaLabel") },
              { value: "CTO", label: t("ctoLabel") },
            ]}
          />
        )}
        {isInvestment && (
          <>
            <Select
              label={t("taxTreatment")}
              name="taxTreatment"
              value={taxTreatment}
              onChange={(e) => setTaxTreatment(e.target.value)}
              options={[
                { value: "TAXABLE", label: t("taxTreatmentTaxable") },
                { value: "EXEMPT", label: t("taxTreatmentExempt") },
                { value: "DEFERRED", label: t("taxTreatmentDeferred") },
              ]}
            />
            {taxTreatment === "TAXABLE" && (
              <Input
                label={t("taxRatePct")}
                name="taxRatePct"
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={taxRatePct}
                onChange={(e) => setTaxRatePct(e.target.value)}
              />
            )}
          </>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            {tc("cancel")}
          </Button>
          <Button type="submit" disabled={pending || !institutions.length}>
            {pending ? t("creating") : t("submit")}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-[var(--negative)] text-center">{error}</p>
        )}
        {!institutions.length && (
          <p className="text-xs text-[var(--negative)] text-center">{t("addFirst")}</p>
        )}
      </form>
    </Dialog>
  );
}
