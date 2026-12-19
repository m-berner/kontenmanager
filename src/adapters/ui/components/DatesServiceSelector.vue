<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Selector for the source of a stock's next general-meeting and
 * quarterly-report dates. Lives on the Services tab beside `ServiceSelector`
 * (stock quotes) and `MarketDataServiceSelector` (commodities/indexes); it is a
 * third, independent setting. `DatesServiceName` is its own type — only
 * onvista and finanzen.net ever supply these dates.
 */
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {FETCH} from "@/domain/constants";
import type {DatesServiceName} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useSettingsStore} from "@/adapters/ui/stores/settings";

const DATES_SERVICES: readonly DatesServiceName[] = ["onvista", "fnet"];

// Real provider brand names — untranslated, like the other two selectors.
// onvista is no stock-quote provider, so it has no `FETCH.PROVIDERS` entry
// (adding one would offer it in `ServiceSelector`).
const SERVICE_LABELS: Record<DatesServiceName, string> = {
  onvista: "Onvista",
  fnet: FETCH.PROVIDERS.fnet.NAME
};

const {t} = useI18n();
const settings = useSettingsStore();

const datesService = computed({
  get: () => settings.datesService,
  set: (next: string) => {
    log("COMPONENTS DatesServiceSelector: setDatesService");
    void settings.setDatesService(next);
  }
});

log("COMPONENTS DatesServiceSelector: setup");
</script>

<template>
  <p class="text-body-2 text-medium-emphasis mb-2">
    {{ t("views.optionsIndex.datesSource.hint") }}
  </p>
  <v-radio-group v-model="datesService" column>
    <v-radio
        v-for="item in DATES_SERVICES"
        :key="item"
        :label="SERVICE_LABELS[item]"
        :value="item"/>
  </v-radio-group>
</template>
