import type { Scenario } from "../scenario";
import { directoryLookup } from "./directory-lookup";
import { expenseReport } from "./expense-report";
import { invoiceExtract } from "./invoice-extract";
import { irrelevantDetour } from "./irrelevant-detour";
import { leadToCrm } from "./lead-to-crm";
import { researchCompile } from "./research-compile";
import { webToSpreadsheet } from "./web-to-spreadsheet";

/** All eval scenarios, in run order. */
export const scenarios: Scenario[] = [
  webToSpreadsheet,
  invoiceExtract,
  researchCompile,
  directoryLookup,
  // Intent-driven relevance: a confident intent must exclude an off-task detour.
  irrelevantDetour,
  // Complex, multi-app business processes:
  expenseReport,
  leadToCrm,
];
