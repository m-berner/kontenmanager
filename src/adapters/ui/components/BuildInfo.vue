<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this file,
  one could get a copy at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts" setup>
/**
 * @fileoverview Shows which build is installed: version, build time and
 * commit. Two builds can share one version number.
 */
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {useAdapters} from "@/adapters/context";

const {t, locale} = useI18n();
const {browserAdapter} = useAdapters();

const {time, commit, modified} = __BUILD_INFO__;
const version = browserAdapter.manifest().version;

// Not d(): the app's date formats are pinned to UTC for calendar days, and this
// is a point in time, to be read on the user's own clock.
const builtAt = computed(() =>
  new Intl.DateTimeFormat(locale.value, {dateStyle: "medium", timeStyle: "short"}).format(new Date(time))
);

const text = computed(() => [
  t("views.optionsIndex.build.version", {version, time: builtAt.value}),
  commit && `· ${t("views.optionsIndex.build.commit", {commit})}`,
  modified && t("views.optionsIndex.build.modified")
].filter(Boolean).join(" "));
</script>

<template>
  <div id="build-info" class="text-body-small text-center pa-2">
    {{ text }}
  </div>
</template>
