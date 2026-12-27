<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {onBeforeUnmount} from "vue";
import {useI18n} from "vue-i18n";

import {ERROR_CATEGORY} from "@/domain/constants";
import {appError, ERROR_DEFINITIONS, serializeError} from "@/domain/errors";
import type {StockFormProps} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
import {useStockForm} from "@/adapters/ui/composables/useForms";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {acceptUnchanged, isinRules, normalizeSymbol, required, symbolRules, urlRules} from "@/adapters/ui/validationAdapter";

const props = defineProps<StockFormProps>();

const {t} = useI18n();
const {narrow} = useCompactLayout();
const {stockFormData} = useStockForm();
const {fetchAdapter, alertAdapter} = useAdapters();
const settings = useSettingsStore();
const records = useRecordsStore();

// The symbol is backed by a per-account UNIQUE index (stocks_uk4) just like the
// ISIN is (stocks_uk3), so it needs the same duplicate message the ISIN has.
// Its own required and length messages: symbolRules allows 1–32 characters,
// where names need 2–32.
const SYMBOL_RULES = [
  t("validators.symbolRules.required"),
  t("validators.symbolRules.length"),
  t("validators.nameRules.begin"),
  t("validators.symbolRules.duplicate")
];

const ISIN_RULES = [
  t("validators.isinRules.required"),
  t("validators.isinRules.length"),
  t("validators.isinRules.format"),
  t("validators.isinRules.country"),
  t("validators.isinRules.luhn"),
  t("validators.isinRules.duplicate")
];

/**
 * On the update path a value equal to the stored one passes unchecked: import and the repository
 * legitimately store a stock with no ISIN or symbol, and such a record must stay editable. See
 * `acceptUnchanged`.
 */
const storedStock = () => (props.isUpdate ? records.stocks.getById(stockFormData.id) : null);

const isinRulesFor = () => {
  const rules = isinRules(ISIN_RULES, (isin) =>
      records.stocks.isDuplicate(isin, props.isUpdate ? stockFormData.id : undefined));
  return props.isUpdate ? acceptUnchanged(rules, () => storedStock()?.cISIN) : rules;
};

const symbolRulesFor = () => {
  const rules = symbolRules(SYMBOL_RULES, (symbol) =>
      records.stocks.isDuplicateSymbol(symbol, props.isUpdate ? stockFormData.id : undefined));
  return props.isUpdate ? acceptUnchanged(rules, () => storedStock()?.cSymbol, normalizeSymbol) : rules;
};

let isinUpdateSeq = 0;

const onUpdateIsin = async () => {
  log("COMPONENTS DIALOGS FORMS StockForm: onUpdateISIN");

  // Guards against out-of-order fetch resolution: every keystroke that leaves
  // the ISIN at 12 chars re-triggers a fetch, and nothing else stops an older,
  // slower request from resolving after a newer one and overwriting
  // company/symbol with data for a since-corrected ISIN.
  const seq = ++isinUpdateSeq;

  // Without its spaces: an ISIN is often pasted with some, and is valid that way.
  const isin = stockFormData.isin.replace(/\s/g, "").toUpperCase();
  if (isin.length === 12) stockFormData.isin = isin;

  // The user can go on while the lookup runs: save (which empties the form), close the dialog, or type
  // the name and symbol themselves. The answer must not touch any of that.
  const before = {company: stockFormData.company, symbol: stockFormData.symbol};
  const isOutdated = () => seq !== isinUpdateSeq || stockFormData.isin !== isin;
  const fill = (found: { company: string; symbol: string }): void => {
    if (stockFormData.company === before.company) stockFormData.company = found.company;
    if (stockFormData.symbol === before.symbol) stockFormData.symbol = found.symbol;
  };

  try {
    if (!props.isUpdate && stockFormData.isin.length === 12) {
      // In E2E/offline mode the service may be disabled; skip auto-fetch to avoid alerts
      if (settings.service === "none") {
        stockFormData.company = stockFormData.company || "";
        stockFormData.symbol = stockFormData.symbol || "";
        return;
      }
      const companyData = await fetchAdapter.fetchCompanyData(isin);
      if (isOutdated()) return;
      fill(companyData);
    }
  } catch (err) {
    if (isOutdated()) return;
    fill({company: "", symbol: ""});
    await alertAdapter.feedbackError(
        t("components.dialogs.forms.stockForm.companyDataErrorTitle"),
        appError(
            ERROR_DEFINITIONS.STOCK_FORM.CODE,
            ERROR_CATEGORY.VALIDATION,
            true
        ),
        {data: {isin, error: serializeError(err)}}
    );
  }
};

onBeforeUnmount(() => {
  isinUpdateSeq++;
});

log("COMPONENTS DIALOGS FORMS StockForm: setup");
</script>

<template>
  <v-container>
    <v-row density="compact">
      <v-text-field
          v-model="stockFormData.isin"
          :counter="12"
          :label="t('components.dialogs.forms.stockForm.isinLabel')"
          :rules="isinRulesFor()"
          autofocus
          variant="outlined"
          @update:model-value="onUpdateIsin"/>
    </v-row>
    <v-row density="compact">
      <v-text-field
          v-model="stockFormData.company"
          :label="t('components.dialogs.forms.stockForm.companyLabel')"
          :rules="[required(t('validators.nameRules.required'))]"
          variant="outlined"/>
    </v-row>
    <v-row density="compact">
      <v-col v-if="!narrow"/>
      <v-col>
        <v-text-field
            v-model="stockFormData.symbol"
            :label="t('components.dialogs.forms.stockForm.symbolLabel')"
            :rules="symbolRulesFor()"
            required
            variant="outlined"/>
      </v-col>
    </v-row>
  </v-container>
  <v-container v-if="props.isUpdate">
    <v-row density="compact">
      <v-col cols="12" sm="6">
        <v-text-field
            v-model="stockFormData.meetingDay"
            :label="t('components.dialogs.forms.stockForm.meetingDayLabel')"
            type="date"
            variant="outlined"/>
      </v-col>
      <v-col cols="12" sm="6">
        <v-text-field
            v-model="stockFormData.quarterDay"
            :label="t('components.dialogs.forms.stockForm.quarterDayLabel')"
            type="date"
            variant="outlined"/>
      </v-col>
    </v-row>
    <v-row density="compact">
      <v-col>
        <v-checkbox
            v-model="stockFormData.fadeOut"
            :label="t('components.dialogs.forms.stockForm.fadeOutLabel')"
            variant="outlined"/>
      </v-col>
      <v-col>
        <v-checkbox
            v-model="stockFormData.firstPage"
            :label="t('components.dialogs.forms.stockForm.firstPageLabel')"
            variant="outlined"/>
      </v-col>
    </v-row>
    <v-row density="compact">
      <!-- `urlRules` allows blank, since the link is optional, and otherwise requires a credential-free
           http(s) URL, matching what `sanitizeExternalUrl` enforces before `useMenu.openLink` hands it
           to `window.open`. -->
      <v-text-field
          v-model="stockFormData.url"
          :label="t('components.dialogs.forms.stockForm.urlLabel')"
          :rules="urlRules(t('validators.urlRules.invalid'))"
          variant="outlined"/>
    </v-row>
  </v-container>
</template>
