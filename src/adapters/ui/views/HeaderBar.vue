<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview HeaderBar component renders the top navigation controls for the
 * main application view. It exposes a set of dialog actions (via the dialog hub)
 * and utility commands like updating quotes, opening options, and launching CRUD
 * dialogs for Accounts, Stocks, Bookings, and Booking Types.
 *
 * In a narrow window only the most used action keeps its button; the others move
 * into a menu, where they also show their name.
 */
import {computed} from "vue";
import {useI18n} from "vue-i18n";
import {RouterLink} from "vue-router";

import type {MenuActionType, ViewTypeSelectionType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import DialogPort from "@/adapters/ui/components/DialogPort.vue";
import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
import {useHeaderBarActions} from "@/adapters/ui/composables/useHeaderBarActions";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

const COMPANY: ViewTypeSelectionType = "company";

const {t} = useI18n();
const runtime = useRuntimeStore();
const records = useRecordsStore();

const {onIconClick} = useHeaderBarActions(t);
const {compact, short} = useCompactLayout();

type HeaderAction = {
  /** Becomes the element's id, which `onIconClick` runs the action by. */
  id: MenuActionType;
  icon: string;
  title: `views.headerBar.${
      | "addAccount" | "addBooking" | "addBookingType" | "addStock" | "deleteAccount" | "deleteBookingType"
      | "exportToFile" | "fadeInStock" | "importDatabase" | "settings" | "showAccounting"
      | "updateAccount" | "updateBookingType" | "updateQuote"}`;
  /** Where it is offered; missing means everywhere. */
  on?: "company" | "others";
  /** Keeps its own button in a narrow window. */
  primary?: boolean;
  color?: string;
};

/** Grouped as the full header spaces them, and as the menu divides them. */
const ACTION_GROUPS: HeaderAction[][] = [
  [{id: "updateQuote", icon: "$reload", title: "views.headerBar.updateQuote", on: "company", primary: true}],
  [
    {id: "addStock", icon: "$addCompany", title: "views.headerBar.addStock", on: "company"},
    {id: "fadeInStock", icon: "$fadeInCompany", title: "views.headerBar.fadeInStock", on: "company"}
  ],
  [
    {id: "addAccount", icon: "$addAccount", title: "views.headerBar.addAccount", on: "others"},
    {id: "updateAccount", icon: "$updateAccount", title: "views.headerBar.updateAccount", on: "others"},
    {id: "deleteAccountConfirmation", icon: "$deleteAccount", title: "views.headerBar.deleteAccount", on: "others"}
  ],
  [{id: "addBooking", icon: "$addBooking", title: "views.headerBar.addBooking", on: "others", primary: true}],
  [
    {id: "addBookingType", icon: "$addBookingType", title: "views.headerBar.addBookingType", on: "others"},
    {id: "updateBookingType", icon: "$updateBookingType", title: "views.headerBar.updateBookingType", on: "others"},
    {id: "deleteBookingType", icon: "$deleteBookingType", title: "views.headerBar.deleteBookingType", on: "others"}
  ],
  [
    {id: "exportDatabase", icon: "$exportToFile", title: "views.headerBar.exportToFile", on: "others"},
    {id: "importDatabase", icon: "$importDatabase", title: "views.headerBar.importDatabase", on: "others"}
  ],
  [{id: "showAccounting", icon: "$showAccounting", title: "views.headerBar.showAccounting", on: "others"}],
  [{id: "setting", icon: "$settings", title: "views.headerBar.settings", color: "grey"}]
];

/** A group without an action in this view stays, empty: the full header keeps its space. */
const groups = computed(() => {
  const here = runtime.getCurrentView === COMPANY ? "company" : "others";
  return ACTION_GROUPS.map((group) => group
      .filter((action) => !action.on || action.on === here)
      .map((action) => ({...action, title: t(action.title)})));
});
/** The buttons in the bar, grouped. */
const barGroups = computed(() =>
    compact.value ? [groups.value.flat().filter((action) => action.primary)] : groups.value
);
/** The entries of the menu in a narrow window, grouped. */
const menuGroups = computed(() =>
    groups.value.map((group) => group.filter((action) => !action.primary)).filter((group) => group.length > 0)
);

log("VIEWS HeaderBar: setup");
</script>

<template>
  <v-app-bar :absolute="short" :height="compact ? 64 : 75" app flat>
    <v-spacer v-if="!compact"/>
    <RouterLink
        id="home"
        class="router-link-active"
        to="/"
        @click="onIconClick">
      <v-tooltip :text="t('views.headerBar.home')" location="top">
        <template v-slot:activator="{ props }">
          <v-app-bar-nav-icon
              :aria-label="t('views.headerBar.home')"
              color="grey"
              icon="$home"
              size="large"
              v-bind="props"
              variant="tonal"/>
        </template>
      </v-tooltip>
    </RouterLink>
    <RouterLink
        v-if="records.isDepot"
        id="company"
        class="router-link-active"
        to="/company"
        @click="onIconClick">
      <v-tooltip :text="t('views.headerBar.company')" location="top">
        <template v-slot:activator="{ props }">
          <v-app-bar-nav-icon
              :aria-label="t('views.headerBar.company')"
              color="grey"
              icon="$showCompany"
              size="large"
              v-bind="props"
              variant="tonal"/>
        </template>
      </v-tooltip>
    </RouterLink>
    <v-spacer/>
    <template v-for="(group, index) in barGroups" :key="index">
      <v-tooltip
          v-for="action in group"
          :key="action.id"
          :text="action.title"
          location="top">
        <template v-slot:activator="{ props }">
          <v-app-bar-nav-icon
              :id="action.id"
              :aria-label="action.title"
              :color="action.color"
              :icon="action.icon"
              size="large"
              v-bind="props"
              variant="tonal"
              @click="onIconClick"/>
        </template>
      </v-tooltip>
      <v-spacer v-if="!compact"/>
    </template>
    <v-menu v-if="compact">
      <template v-slot:activator="{ props }">
        <v-app-bar-nav-icon
            id="moreActions"
            :aria-label="t('views.headerBar.more')"
            icon="$dots"
            size="large"
            v-bind="props"
            variant="tonal"/>
      </template>
      <v-list>
        <template v-for="(group, index) in menuGroups" :key="index">
          <v-divider v-if="index > 0"/>
          <v-list-item
              v-for="action in group"
              :id="action.id"
              :key="action.id"
              :prepend-icon="action.icon"
              :title="action.title"
              @click="onIconClick"/>
        </template>
      </v-list>
    </v-menu>
  </v-app-bar>
  <DialogPort/>
</template>
