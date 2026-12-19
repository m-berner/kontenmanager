/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import {Window} from "happy-dom";

// The providers parse pages with DOMParser; everything else they use (fetch,
// AbortController, URL) is native to Node.
const window = new Window();
(globalThis as unknown as { DOMParser: unknown }).DOMParser = window.DOMParser;
