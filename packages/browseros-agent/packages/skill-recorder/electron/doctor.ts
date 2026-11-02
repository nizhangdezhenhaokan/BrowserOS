import { existsSync } from "node:fs";
import { createRequire } from "node:module";

import { CAPTURE_SOURCES, FULL_CAPTURE } from "../common/config";
import type {
  ActiveWindowInfo,
  BrowserUrlInfo,
  DoctorReport,
  DoctorSource,
} from "../common/ipc";
import { browserUrlProviderKind } from "./collectors/url-provider";
import { getBrowserAiConfigStatus } from "./ai/browser-config";
import { sessionsRoot } from "./recorder/session-store";

const require = createRequire(import.meta.url);

function checkActiveWindow(): ActiveWindowInfo {
  try {
    if (process.platform === "win32") {
      const modulePath = require.resolve("koffi");
      require("koffi");
      return { ok: true, provider: "koffi", path: modulePath };
    }
    const modulePath = require.resolve("get-windows");
    return { ok: existsSync(modulePath), provider: "get-windows", path: modulePath };
  } catch (err) {
    return {
      ok: false,
      provider: "missing",
      path: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function checkBrowserUrl(): BrowserUrlInfo {
  const kind = browserUrlProviderKind();
  return { kind, supported: kind !== "none" };
}

/** Whether a capture source can work at all on the current platform. */
function sourceSupport(key: string, browserUrl: BrowserUrlInfo): { supported: boolean; note?: string } {
  if (key === "browserUrls" && !browserUrl.supported) {
    return { supported: false, note: "Not available on this platform" };
  }
  return { supported: true };
}

/** Environment readiness check surfaced in the UI and (later) a CLI `doctor` command. */
export async function runDoctor(): Promise<DoctorReport> {
  const config = FULL_CAPTURE;
  const browserUrl = checkBrowserUrl();

  const activeSources: DoctorSource[] = CAPTURE_SOURCES.filter((s) => config[s.key]).map((s) => {
    const support = sourceSupport(s.key, browserUrl);
    return { key: s.key, label: s.label, tier: s.tier, cost: s.cost, supported: support.supported, note: support.note };
  });

  return {
    platform: process.platform,
    aiModel: await getBrowserAiConfigStatus(),
    activeWindow: checkActiveWindow(),
    browserUrl,
    sessionsDir: sessionsRoot(),
    activeSources,
  };
}
