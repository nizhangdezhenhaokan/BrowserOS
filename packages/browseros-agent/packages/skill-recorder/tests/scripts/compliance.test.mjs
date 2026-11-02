import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertPortableLockfileRegistries,
  assertPolicyCapableNpm,
  assertReviewedInstallScripts,
  normalizeLockfileRegistryUrls,
} from "../../scripts/check-lockfile-portability.mjs";
import {
  assertReviewedPackagePath,
  exitCodeForSignal,
  sanitizeElectronEnvironment,
  verifyReviewedRuntime,
} from "../../scripts/run-reviewed-electron.mjs";
import {
  assertLockfileClosure,
  assertNoRemovedModelRuntimeDependencies,
  assertReviewedTessdataPins,
  buildArtisticSourceSpecs,
  buildComplianceSourceSpecs,
  buildNativeSourceSpecs,
  buildStaticRemoteMaterialSpecs,
  buildTesseractNoticeSpecs,
  buildTesseractSourceSpecs,
  deterministicGitConfigArgs,
  detectLinuxLibc,
  findPackageLicenseFiles,
  hasExpectedFileHeader,
  isCommitToken,
  isLicenseFileName,
  legalTextSpecs,
  nativePayloadCandidates,
  releaseTargets,
  resolveReviewedCommit,
  reviewedSharpLibvipsLicenseEntry,
  reviewedSharpLicenseEntry,
  reviewedMaterialHash,
  renderRelinking,
  selectNativePayload,
  splitSpdxAnd,
  verifyComplianceDirectory,
} from "../../scripts/compliance.mjs";

const nativeVersions = {
  aom: "3.14.1",
  archive: "3.8.7",
  cairo: "1.18.4",
  cgif: "0.5.3",
  exif: "0.6.26",
  expat: "2.8.1",
  ffi: "3.5.2",
  fontconfig: "2.18.1",
  freetype: "2.14.3",
  fribidi: "1.0.16",
  glib: "2.89.0",
  harfbuzz: "14.2.1",
  heif: "1.23.0",
  highway: "1.4.0",
  imagequant: "2.4.1",
  lcms: "2.19.1",
  mozjpeg: "0826579",
  pango: "1.57.1",
  pixman: "0.46.4",
  png: "1.6.58",
  "proxy-libintl": "0.5",
  rsvg: "2.62.3",
  tiff: "732665c",
  uhdr: "13a058f",
  vips: "8.18.3",
  webp: "1.6.0",
  xml2: "2.15.3",
  "zlib-ng": "2.3.3",
};

const sourceCommits = {
  "mozjpeg@0826579": "08265790774cd0714832c9e675522acbe5581437",
  "tiff@732665c": "732665c2c8785cec3e1f46ba9908575f0f3a8059",
  "tiff@d01a94b": "d01a94be176f5f6a87f7ee1c0b32e65416aa2b4d",
  "uhdr@13a058f": "13a058f452d846e43d4691f6885eeeaa8b0ea8d0",
  "uhdr@1acdbed": "1acdbed8c712e6923ebf9de4e7c8d8dda06509e9",
};

const specOptions = {
  platform: "win32",
  sharpVersion: "0.35.3",
  sharpLibvipsVersion: "1.3.2",
  electronVersion: "43.1.1",
  ffmpegRevision: "ad41607c61898cf7150e0fb20fe4bbabd44922a3",
  sourceCommits,
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const repoManifest = JSON.parse(
  await readFile(path.join(repoRoot, "package.json"), "utf8"),
);
const repoLock = JSON.parse(
  await readFile(path.join(repoRoot, "package-lock.json"), "utf8"),
);
const repoPolicy = JSON.parse(
  await readFile(path.join(repoRoot, "third_party", "compliance-policy.json"), "utf8"),
);

test("license filenames include common suffixed forms", () => {
  assert.equal(isLicenseFileName("LICENSE"), true);
  assert.equal(isLicenseFileName("LICENSE-MIT.txt"), true);
  assert.equal(isLicenseFileName("NOTICE.md"), true);
  assert.equal(isLicenseFileName("thirdpartynotices.txt"), true);
  assert.equal(isLicenseFileName("README.md"), false);
});

test("canonical legal texts use immutable reviewed sources", () => {
  for (const spec of legalTextSpecs) {
    assert.match(
      spec.url,
      /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\//,
      `${spec.id} must use an immutable source revision`,
    );
  }
});

test("nested package legal files are discovered", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-licenses-"));
  try {
    await mkdir(path.join(root, "google"), { recursive: true });
    await mkdir(path.join(root, "vendor", "node-api"), { recursive: true });
    await writeFile(path.join(root, "LICENSE"), "root license");
    await writeFile(path.join(root, "google", "LICENSE"), "vendored license");
    await writeFile(
      path.join(root, "vendor", "node-api", "thirdpartynotices.txt"),
      "vendored notices",
    );
    assert.deepEqual(findPackageLicenseFiles(root), [
      "google/LICENSE",
      "LICENSE",
      "vendor/node-api/thirdpartynotices.txt",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Tesseract WebAssembly source and notices are pinned to the reviewed build", () => {
  const sources = buildTesseractSourceSpecs(repoPolicy.tesseract);
  assert.equal(sources.length, 10);
  assert.deepEqual(
    new Set(sources.map(({ id }) => id)),
    new Set([
      "tesseract-js-core@7.0.0",
      ...Object.entries(repoPolicy.tesseract.sourceRevisions)
        .filter(([name]) => name !== "core")
        .map(([name, revision]) => `tesseract-core-${name}@${revision}`),
    ]),
  );
  for (const source of sources) {
    assert.match(source.gitRevision, /^[a-f0-9]{40}$/);
    assert.match(source.url, new RegExp(`${source.gitRevision}$`));
    assert.match(source.fileName, /\.tar$/);
  }

  const notices = buildTesseractNoticeSpecs(repoPolicy.tesseract);
  assert.equal(notices.length, 10);
  assert(notices.some(({ id }) => id === "tessdata-fast-license"));
  for (const notice of notices) {
    assert.doesNotMatch(notice.url, /\/(?:master|main|HEAD)(?:\/|$)/);
    assert.match(notice.outputPath, /^tesseract-core\//);
    assert.match(repoPolicy.remoteMaterials[notice.id], /^[a-f0-9]{64}$/);
  }
});

test("runtime tessdata pins match the reviewed model policy", async () => {
  const source = await readFile(
    path.join(repoRoot, "electron", "sensitive", "tessdata-source.ts"),
    "utf8",
  );
  assert.doesNotThrow(() =>
    assertReviewedTessdataPins(source, repoPolicy.tesseract.tessdata),
  );
  assert.throws(
    () =>
      assertReviewedTessdataPins(
        source.replace(repoPolicy.tesseract.tessdata.revision, "f".repeat(40)),
        repoPolicy.tesseract.tessdata,
      ),
    /has not been reviewed/,
  );
});

test("Artistic-2.0 packages retain exact Standard Version source", () => {
  const sources = buildArtisticSourceSpecs(repoLock, repoPolicy.artisticPackages);
  assert.equal(sources.length, 5);
  for (const source of sources) {
    assert.match(source.url, /^https:\/\/registry\.npmjs\.org\/[^/]+\/-\/[^/]+\.tgz$/);
    assert.match(source.reason, /Standard Version source/);
  }

  const changed = structuredClone(repoLock);
  changed.packages["node_modules/editions"].version = "99.0.0";
  assert.throws(
    () => buildArtisticSourceSpecs(changed, repoPolicy.artisticPackages),
    /have not been reviewed/,
  );
});

test("every reviewed source hash is referenced by the release manifest", () => {
  const darwinVersions = {
    ...nativeVersions,
    archive: "3.8.8",
    expat: "2.8.2",
    ffi: "3.6.0",
    glib: "2.89.1",
    heif: "1.23.1",
    pango: "1.58.0",
    rsvg: "2.62.90",
    tiff: "d01a94b",
    uhdr: "1acdbed",
  };
  const expected = [
    ...buildComplianceSourceSpecs(nativeVersions, repoLock, repoPolicy, "win32"),
    ...buildComplianceSourceSpecs(darwinVersions, repoLock, repoPolicy, "darwin"),
  ].map(({ id }) => id);
  assert.deepEqual(
    new Set(Object.keys(repoPolicy.sourceMaterials)),
    new Set(expected),
  );
});

test("native source manifest covers dependencies, build scripts, and patches", () => {
  const sources = buildNativeSourceSpecs(nativeVersions, specOptions);

  const ids = new Set(sources.map(({ id }) => id));
  for (const [dependency, version] of Object.entries(nativeVersions)) {
    assert(ids.has(`sharp-native-${dependency}@${version}`), `missing ${dependency}`);
  }
  for (const required of [
    "sharp",
    "sharp-libvips-build",
    "libvips-windows-build",
    "electron-ffmpeg",
    "electron",
    "electron-ffmpeg-patch-link-with-loader-path",
  ]) {
    assert(ids.has(required), `missing ${required}`);
  }
  const ffmpeg = sources.find(({ id }) => id === "electron-ffmpeg");
  assert.equal(
    ffmpeg.fileName,
    "electron-ffmpeg-ad41607c61898cf7150e0fb20fe4bbabd44922a3.tar",
  );
  assert.equal(
    ffmpeg.gitRepository,
    "https://chromium.googlesource.com/chromium/third_party/ffmpeg",
  );
  assert.doesNotMatch(ffmpeg.url, /\+archive/);
});

test("source ids are version qualified so both platform payloads coexist", () => {
  const windows = buildNativeSourceSpecs(nativeVersions, specOptions);
  const posix = buildNativeSourceSpecs(
    { ...nativeVersions, archive: "3.8.8", tiff: "d01a94b", uhdr: "1acdbed" },
    { ...specOptions, platform: "darwin" },
  );
  assert(windows.some(({ id }) => id === "sharp-native-archive@3.8.7"));
  assert(posix.some(({ id }) => id === "sharp-native-archive@3.8.8"));
  const shared = new Set(windows.map(({ id }) => id));
  assert(
    posix.some(({ id }) => id.startsWith("sharp-native-") && !shared.has(id)),
    "platform payloads must be able to pin different component versions",
  );
});

test("only components present in the payload manifest are required", () => {
  const trimmed = { ...nativeVersions };
  delete trimmed.aom;
  const ids = new Set(buildNativeSourceSpecs(trimmed, specOptions).map(({ id }) => id));
  assert.equal(ids.has("sharp-native-aom@3.14.1"), false);
  assert.equal([...ids].some((id) => id.startsWith("sharp-native-spng")), false);
});

test("an unknown payload component fails closed", () => {
  assert.throws(
    () => buildNativeSourceSpecs({ ...nativeVersions, brandnew: "1.0.0" }, specOptions),
    /has no reviewed source builder/,
  );
});

test("commit-identified components resolve to reviewed immutable revisions", () => {
  assert.equal(isCommitToken("732665c"), true);
  assert.equal(isCommitToken("4.7.1"), false);
  assert.equal(
    resolveReviewedCommit("tiff", "732665c", sourceCommits),
    "732665c2c8785cec3e1f46ba9908575f0f3a8059",
  );
  assert.throws(
    () => resolveReviewedCommit("tiff", "abcdef1", sourceCommits),
    /no reviewed 40-character upstream commit/,
  );
  assert.throws(
    () => resolveReviewedCommit("tiff", "732665c", { "tiff@732665c": "f".repeat(40) }),
    /does not extend the manifest token/,
  );

  const sources = buildNativeSourceSpecs(nativeVersions, specOptions);
  for (const [id, repository, revision] of [
    ["sharp-native-tiff@732665c", "https://gitlab.com/libtiff/libtiff.git", "732665c2c8785cec3e1f46ba9908575f0f3a8059"],
    ["sharp-native-uhdr@13a058f", "https://github.com/google/libultrahdr.git", "13a058f452d846e43d4691f6885eeeaa8b0ea8d0"],
    ["sharp-native-mozjpeg@0826579", "https://github.com/mozilla/mozjpeg.git", "08265790774cd0714832c9e675522acbe5581437"],
  ]) {
    const spec = sources.find((entry) => entry.id === id);
    assert(spec, `missing ${id}`);
    assert.equal(spec.gitRepository, repository);
    assert.equal(spec.gitRevision, revision);
    assert.doesNotMatch(spec.url, /archive\/refs/);
  }
});

test("commit-identified components fall back to tagged tarballs", () => {
  const sources = buildNativeSourceSpecs(
    { ...nativeVersions, tiff: "4.7.1", uhdr: "1.4.0", mozjpeg: "4.1.5" },
    specOptions,
  );
  assert.equal(
    sources.find(({ id }) => id === "sharp-native-tiff@4.7.1").gitRepository,
    undefined,
  );
  assert.match(
    sources.find(({ id }) => id === "sharp-native-uhdr@1.4.0").url,
    /archive\/refs\/tags\/v1\.4\.0\.tar\.gz$/,
  );
});

test("build patches match the platform that applies them", () => {
  const windows = new Set(buildNativeSourceSpecs(nativeVersions, specOptions).map(({ id }) => id));
  const posix = new Set(
    buildNativeSourceSpecs(nativeVersions, { ...specOptions, platform: "darwin" }).map(
      ({ id }) => id,
    ),
  );

  // Windows patches all live inside the build-win64-mxe archive.
  assert(windows.has("libvips-windows-build"));
  assert.equal([...windows].some((id) => id.startsWith("sharp-patch-")), false);

  assert.equal(posix.has("libvips-windows-build"), false);
  for (const required of [
    "sharp-patch-glib-without-gregex",
    "sharp-patch-libvips-soversion",
    "sharp-patch-mozjpeg-simd-fdct",
    "sharp-patch-uhdr-platform-detection",
  ]) {
    assert(posix.has(required), `missing ${required}`);
  }
  for (const removed of [
    "sharp-patch-aom",
    "sharp-patch-highway",
    "sharp-patch-libvips-heif",
  ]) {
    assert.equal(posix.has(removed), false, `${removed} is no longer applied upstream`);
  }
});

test("every source specification uses an immutable revision or release", () => {
  for (const platform of ["win32", "darwin"]) {
    for (const spec of buildNativeSourceSpecs(nativeVersions, { ...specOptions, platform })) {
      assert.doesNotMatch(
        spec.url,
        /\/(?:master|main|HEAD)(?:[/.]|$)|pull\/\d+\.(?:patch|diff)|patch-diff\.githubusercontent/,
        `${spec.id} must not reference a mutable upstream ref`,
      );
      if (spec.gitRevision) assert.match(spec.gitRevision, /^[0-9a-f]{40}$/);
    }
  }
});

test("git archives ignore host line-ending and global attribute settings", () => {
  assert.deepEqual(deterministicGitConfigArgs, [
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.eol=lf",
    "-c",
    "core.attributesFile=",
    "-c",
    "tar.umask=0002",
  ]);
});

test("removed model runtime dependencies cannot re-enter the lockfile", () => {
  assert.doesNotThrow(() => assertNoRemovedModelRuntimeDependencies({ packages: {} }));
  for (const name of ["@github/copilot", "@github/copilot-sdk", "@github/copilot-win32-x64", "@huggingface/transformers", "onnxruntime-node", "onnxruntime-web", "onnxruntime-common"]) {
    assert.throws(() => assertNoRemovedModelRuntimeDependencies({
      packages: { [`node_modules/${name}`]: { version: "1.0.0" } },
    }), /Unexpected removed model runtime/);
  }
});
test("platform Sharp/libvips packages use the reviewed LGPL text", () => {
  const pkg = {
    name: "@img/sharp-libvips-linux-x64",
    version: "1.2.4",
    license: "LGPL-3.0-or-later",
    lockPath: "node_modules/@img/sharp-libvips-linux-x64",
  };
  const entry = reviewedSharpLibvipsLicenseEntry(pkg, {
    sharpLibvips: { version: "1.2.4" },
  });
  assert.equal(entry.licenseSource, "licenses/LGPL-3.0.txt");
  assert.throws(
    () =>
      reviewedSharpLibvipsLicenseEntry(
        { ...pkg, version: "1.2.5" },
        { sharpLibvips: { version: "1.2.4" } },
      ),
    /No reviewed Sharp\/libvips license override/,
  );
  assert.throws(
    () =>
      reviewedSharpLibvipsLicenseEntry(
        { ...pkg, license: "UNKNOWN" },
        { sharpLibvips: { version: "1.2.4" } },
      ),
    /unexpected license metadata/,
  );
});

test("compound SPDX expressions are split into individual terms", () => {
  assert.deepEqual(splitSpdxAnd("Apache-2.0 AND LGPL-3.0-or-later AND MIT"), [
    "Apache-2.0",
    "LGPL-3.0-or-later",
    "MIT",
  ]);
  assert.deepEqual(splitSpdxAnd("(MIT AND Apache-2.0)"), ["MIT", "Apache-2.0"]);
  assert.deepEqual(splitSpdxAnd("MIT"), ["MIT"]);
  assert.deepEqual(splitSpdxAnd(undefined), []);
});

test("every declared Sharp license term resolves to concrete text", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-sharp-license-"));
  try {
    await writeFile(
      path.join(root, "LICENSE"),
      "                              Apache License\n                        Version 2.0, January 2004\n",
    );
    const policy = { sharp: "0.35.3", sharpLibvips: { version: "1.3.2" } };
    const pkg = {
      name: "@img/sharp-win32-arm64",
      version: "0.35.3",
      license: "Apache-2.0 AND LGPL-3.0-or-later",
      lockPath: "node_modules/@img/sharp-win32-arm64",
      directory: root,
    };
    const entry = reviewedSharpLicenseEntry(pkg, policy, ["LICENSE"]);
    assert.equal(entry.licenseSource, "LICENSE, licenses/LGPL-3.0.txt");
    assert.match(entry.text, /Apache License/);
    assert.match(entry.text, /licenses\/LGPL-3\.0\.txt/);

    const wasm = reviewedSharpLicenseEntry(
      { ...pkg, name: "@img/sharp-wasm32", license: "Apache-2.0 AND LGPL-3.0-or-later AND MIT" },
      policy,
      ["LICENSE"],
    );
    assert.match(wasm.licenseSource, /canonical SPDX MIT text/);
    assert.match(wasm.text, /MIT License/);

    // The permissive half alone is never enough for a compound expression.
    assert.throws(
      () => reviewedSharpLicenseEntry(pkg, policy, []),
      /declares Apache-2\.0 but ships no Apache license text/,
    );
    assert.throws(
      () => reviewedSharpLicenseEntry({ ...pkg, license: "Apache-2.0 AND GPL-3.0" }, policy, ["LICENSE"]),
      /unexpected license metadata/,
    );
    assert.throws(
      () => reviewedSharpLicenseEntry({ ...pkg, version: "0.35.4" }, policy, ["LICENSE"]),
      /No reviewed Sharp license override/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exactly one architecture-matched native payload is packaged", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-payload-"));
  try {
    const make = async (name) => {
      const directory = path.join(root, name.replaceAll("/", "_"));
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "versions.json"), JSON.stringify({ vips: "8.18.3" }));
      return { name, version: "0.35.3", directory, lockPath: `node_modules/${name}` };
    };
    const win64 = await make("@img/sharp-win32-x64");
    const winArm = await make("@img/sharp-win32-arm64");
    const wasm = await make("@img/sharp-wasm32");
    const rogue = await make("@img/sharp-linux-x64");

    assert.equal(
      selectNativePayload([winArm, wasm], { platform: "win32", arch: "arm64" }).name,
      "@img/sharp-win32-arm64",
    );
    assert.throws(
      () => selectNativePayload([wasm], { platform: "win32", arch: "arm64" }),
      /No Sharp native payload is installed/,
    );
    assert.throws(
      () => selectNativePayload([win64], { platform: "win32", arch: "arm64" }),
      /Unexpected Sharp native payload installed/,
    );
    assert.throws(
      () => selectNativePayload([winArm, rogue], { platform: "win32", arch: "arm64" }),
      /Unexpected Sharp native payload installed/,
    );
    assert.throws(
      () => selectNativePayload([winArm], { platform: "freebsd", arch: "x64" }),
      /is not a reviewed Sharp native platform/,
    );

    const musl = await make("@img/sharp-libvips-linuxmusl-x64");
    const glibc = await make("@img/sharp-libvips-linux-x64");
    // npm installs both Linux payloads on every host because package-lock.json cannot
    // record `libc`; the running C library decides which one is authoritative.
    assert.equal(
      selectNativePayload([musl, glibc], { platform: "linux", arch: "x64", libc: "glibc" }).name,
      "@img/sharp-libvips-linux-x64",
    );
    assert.equal(
      selectNativePayload([musl, glibc], { platform: "linux", arch: "x64", libc: "musl" }).name,
      "@img/sharp-libvips-linuxmusl-x64",
    );
    // With only one payload installed there is nothing to disambiguate, so a libc
    // misdetection must not turn a working install into a hard failure.
    assert.equal(
      selectNativePayload([musl], { platform: "linux", arch: "x64", libc: "glibc" }).name,
      "@img/sharp-libvips-linuxmusl-x64",
    );
    assert.throws(
      () => selectNativePayload([musl, glibc], { platform: "darwin", arch: "x64" }),
      /Unexpected Sharp native payload installed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  assert.equal(detectLinuxLibc({ getReport: () => ({ header: { glibcVersionRuntime: "2.39" } }) }), "glibc");
  assert.equal(detectLinuxLibc({ getReport: () => ({ header: {} }) }), "musl");
  assert.equal(detectLinuxLibc({ getReport: () => ({}) }), "musl");
  assert.ok(["glibc", "musl"].includes(detectLinuxLibc()));

  assert.deepEqual(Object.keys(nativePayloadCandidates).sort(), [
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-arm64",
    "win32-x64",
  ]);
  assert.deepEqual(releaseTargets, ["win32-x64", "win32-arm64", "darwin-arm64"]);
});

test("the lockfile resolves every dependency npm ci needs on other platforms", async () => {
  const lock = JSON.parse(await readFile(path.join(repoRoot, "package-lock.json"), "utf8"));
  assert.doesNotThrow(() => assertLockfileClosure(lock));

  // npm on Windows drops entries that only Linux and macOS install, which breaks the
  // documented `npm ci` source-install path.
  const pruned = structuredClone(lock);
  delete pruned.packages["node_modules/@emnapi/runtime"];
  assert.throws(
    () => assertLockfileClosure(pruned),
    /@img\/sharp-wasm32 -> @emnapi\/runtime/,
  );

  assert.doesNotThrow(() =>
    assertLockfileClosure({
      packages: {
        "": { dependencies: { a: "^1.0.0" } },
        "node_modules/a": { version: "1.0.0", dependencies: { b: "^1.0.0" } },
        "node_modules/a/node_modules/b": { version: "1.0.0" },
      },
    }),
  );
  assert.throws(
    () => assertLockfileClosure({ packages: { "": { dependencies: { a: "^1.0.0" } } } }),
    /<root> -> a/,
  );
  assert.throws(() => assertLockfileClosure({}), /must declare a packages map/);
});

test("Electron notices are reviewed per release target", async () => {
  const policy = JSON.parse(
    await readFile(path.join(repoRoot, "third_party", "compliance-policy.json"), "utf8"),
  );
  // Chromium's notice file differs per platform, so a single reviewed hash would either
  // fail macOS or wave through an unreviewed Windows notice.
  assert.deepEqual(Object.keys(policy.electron.notices).sort(), [...releaseTargets].sort());
  const chromium = new Set(
    releaseTargets.map((target) => policy.electron.notices[target]["LICENSES.chromium.html"]),
  );
  assert.equal(chromium.size, 2, "Windows and macOS ship different Chromium notices");
  for (const target of releaseTargets) {
    assert.ok(policy.electron.distributions[target], `${target} needs a reviewed distribution`);
    for (const notice of ["LICENSE.electron.txt", "LICENSES.chromium.html"]) {
      assert.match(policy.electron.notices[target][notice], /^[a-f0-9]{64}$/);
    }
  }
});

test("the lockfile is registry-portable and install scripts are reviewed", async () => {
  assert.doesNotThrow(() => assertPortableLockfileRegistries(repoLock));
  assert.doesNotThrow(() => assertReviewedInstallScripts(repoLock, repoManifest));

  const internal = {
    packages: {
      "node_modules/example": {
        version: "1.0.0",
        resolved:
          "https://ms-feed-25.pkgs.visualstudio.com/feed/_packaging/npm/npm/registry/example/-/example-1.0.0.tgz",
      },
    },
  };
  assert.throws(
    () => assertPortableLockfileRegistries(internal),
    /non-portable resolved URLs/,
  );
  assert.equal(normalizeLockfileRegistryUrls(internal), 1);
  assert.equal(
    internal.packages["node_modules/example"].resolved,
    "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
  );
  assert.doesNotThrow(() => assertPortableLockfileRegistries(internal));

  const scriptLock = {
    packages: {
      "node_modules/native-alias": {
        version: "2.0.0",
        resolved: "https://registry.npmjs.org/native/-/native-2.0.0.tgz",
        hasInstallScript: true,
      },
      "node_modules/noisy": {
        version: "3.0.0",
        resolved: "https://registry.npmjs.org/noisy/-/noisy-3.0.0.tgz",
        hasInstallScript: true,
      },
    },
  };
  assert.doesNotThrow(() =>
    assertReviewedInstallScripts(scriptLock, {
      allowScripts: { "native@2.0.0": true, noisy: false },
    }),
  );
  assert.throws(
    () =>
      assertReviewedInstallScripts(scriptLock, {
        allowScripts: { "native-alias": false },
      }),
    /does not match an install-script package/,
  );
  assert.throws(
    () =>
      assertReviewedInstallScripts(scriptLock, {
        allowScripts: { native: true },
      }),
    /must pin an installed package version/,
  );
  assert.throws(
    () => assertReviewedInstallScripts(scriptLock, { allowScripts: {} }),
    /has no reviewed decision/,
  );
  assert.doesNotThrow(() => assertPolicyCapableNpm("11.17.0"));
  assert.doesNotThrow(() => assertPolicyCapableNpm("12.0.0"));
  assert.throws(
    () => assertPolicyCapableNpm("11.16.0"),
    /npm 11\.17\.0 or newer/,
  );

  assert.deepEqual(
    sanitizeElectronEnvironment({
      ELECTRON_OVERRIDE_DIST_PATH: "unreviewed",
      npm_config_electron_customdir: "wrong-release",
      npm_config_electron_mirror: "https://example.invalid",
      npm_package_config_electron_customFilename: "wrong.zip",
      npm_package_config_electron_use_remote_checksums: "1",
      PATH: "retained",
    }),
    { PATH: "retained" },
  );
  assert.doesNotThrow(() =>
    assertReviewedPackagePath("electron.exe", "electron.exe"),
  );
  assert.throws(
    () => assertReviewedPackagePath("electron.exe", "unreviewed.exe"),
    /does not match the reviewed runtime/,
  );
  assert.equal(exitCodeForSignal("SIGINT"), 130);
  assert.equal(exitCodeForSignal("SIGTERM"), 143);
});

test("unreviewed source hashes fail closed", () => {
  assert.equal(
    reviewedMaterialHash("source", { source: "a".repeat(64) }, "Source material"),
    "a".repeat(64),
  );
  assert.throws(
    () => reviewedMaterialHash("missing", {}, "Source material"),
    /has no reviewed SHA-256/,
  );
});

test("relinking instructions use platform-specific native paths", () => {
  const sources = [
    "sharp-libvips-build",
    "electron",
    "electron-ffmpeg",
    "electron-ffmpeg-patch-link-with-loader-path",
  ].map((id) => ({ id, file: `sources/${id}.tar.gz` }));
  const native = {
    packages: [
      {
        name: "@img/sharp-libvips-darwin-arm64",
        binaries: [{ file: "lib/libvips-cpp.8.18.3.dylib", sha256: "a".repeat(64) }],
      },
    ],
    versions: { vips: "8.18.3", glib: "2.89.1", cairo: "1.18.4" },
  };
  const policy = {
    electron: { version: "43.1.1", ffmpegRevision: "abc" },
    sharp: "0.35.3",
    sharpLibvips: { version: "1.3.2" },
  };
  const mac = renderRelinking(native, { mode: "full", sources }, policy, "darwin");
  assert.match(
    mac,
    /Contents\/Frameworks\/Electron Framework\.framework\/Versions\/A\/Libraries\/libffmpeg\.dylib/,
  );
  assert.doesNotMatch(mac, /build-win64-mxe/);
  assert.match(
    mac,
    /Contents\/Resources\/app\.asar\.unpacked\/node_modules\/@img\/sharp-libvips-darwin-arm64\/lib\/libvips-cpp\.8\.18\.3\.dylib/,
  );
  assert.match(mac, /takes no technical measure to prevent a\r?\nmodified replacement from running/);
  assert.match(mac, /reverse engineer Skill Recorder to/);
  assert.match(mac, /- Sharp: 0\.35\.3/);
  assert.match(mac, /- Sharp\/libvips packaging: 1\.3\.2/);
  assert.match(mac, /- libvips: 8\.18\.3/);

  const linux = renderRelinking(native, { mode: "full", sources }, policy, "linux");
  assert.match(linux, /libffmpeg\.so beside the Skill Recorder executable/);
});

test("distributed notices match the reviewed Sharp and libvips versions", async () => {
  const notices = await readFile(path.join(repoRoot, "docs", "THIRD-PARTY-NOTICES.md"), "utf8");
  assert.match(notices, new RegExp(`sharp/tree/v${repoPolicy.sharp.replaceAll(".", "\\.")}`));
  assert.match(
    notices,
    new RegExp(`sharp-libvips v${repoPolicy.sharpLibvips.version.replaceAll(".", "\\.")}`),
  );
  assert.match(notices, /libvips\s+\[`v8\.18\.3`\]/);
  assert.match(notices, /@img\/sharp-wasm32/);
  assert.doesNotMatch(notices, /v0\.34\.5|v1\.2\.4|v8\.17\.3/);
});

test("archive validation rejects HTML challenge pages", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-archive-"));
  try {
    const challenge = path.join(root, "source.tar.gz");
    await writeFile(challenge, `<!doctype html>${"x".repeat(200)}`);
    assert.equal(await hasExpectedFileHeader("source.tar.gz", challenge), false);

    const gzip = path.join(root, "valid.tar.gz");
    await writeFile(gzip, Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.alloc(200)]));
    assert.equal(await hasExpectedFileHeader("valid.tar.gz", gzip), true);

    const tar = path.join(root, "valid.tar");
    const tarHeader = Buffer.alloc(512);
    tarHeader.write("ustar", 257, "ascii");
    await writeFile(tar, tarHeader);
    assert.equal(await hasExpectedFileHeader("valid.tar", tar), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("licenses-only bundles cannot pass release verification", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-compliance-"));
  try {
    const files = [
      "COMPLIANCE-README.md",
      "LICENSE",
      "NATIVE-COMPONENTS.json",
      "NATIVE-THIRD-PARTY-NOTICES.md",
      "RELINKING.md",
      "THIRD-PARTY-NOTICES.md",
    ];
    await Promise.all(files.map((file) => writeFile(path.join(root, file), `${file}\n`)));
    await writeFile(path.join(root, "THIRD-PARTY-LICENSES.txt"), "x".repeat(1_100));
    await writeFile(
      path.join(root, "LICENSE-INVENTORY.json"),
      JSON.stringify({ packages: [{ name: "example" }], unresolved: [] }),
    );
    await writeFile(
      path.join(root, "REMOTE-MATERIALS.json"),
      JSON.stringify({ materials: [] }),
    );
    await writeFile(
      path.join(root, "SOURCE-MANIFEST.json"),
      JSON.stringify({ mode: "licenses-only", sources: [] }),
    );

    await verifyComplianceDirectory(root, {
      requireSources: false,
      requireRemoteMaterials: false,
    });
    await assert.rejects(
      verifyComplianceDirectory(root, {
        requireSources: true,
        requireRemoteMaterials: false,
      }),
      /requires full corresponding sources/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** 用真实文件和哈希验证启动器，不再依赖已移除的整机安装脚本。 */
test("开发运行时独立校验版本、二进制完整性和路径边界", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-runtime-"));
  const directory = path.join(root, "node_modules", "electron");
  const distribution = path.join(directory, "dist");
  const executable = path.join(distribution, "electron.exe");
  const metadataFile = path.join(directory, ".skill-recorder-reviewed.json");
  const bytes = Buffer.from("reviewed-runtime-fixture");
  const archiveHash = "a".repeat(64);
  const metadata = {
    schemaVersion: 1, version: "43.1.1", platform: "win32", arch: "x64",
    executable: "electron.exe", archiveSha256: archiveHash,
    executableSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const saveMetadata = (value) => writeFile(metadataFile, JSON.stringify(value));
  try {
    await mkdir(distribution, { recursive: true });
    await mkdir(path.join(root, "third_party"));
    await Promise.all([
      writeFile(executable, bytes),
      writeFile(path.join(directory, "package.json"), JSON.stringify({ version: metadata.version })),
      writeFile(path.join(directory, "path.txt"), metadata.executable),
      writeFile(path.join(directory, "checksums.json"), JSON.stringify({
        "electron-v43.1.1-win32-x64.zip": archiveHash,
      })),
      writeFile(path.join(root, "third_party", "compliance-policy.json"), JSON.stringify({
        electron: { version: metadata.version, distributions: { "win32-x64": archiveHash } },
      })),
      saveMetadata(metadata),
    ]);
    assert.equal(await verifyReviewedRuntime(root), executable);

    await writeFile(executable, "modified-runtime");
    await assert.rejects(verifyReviewedRuntime(root), /executable has changed/);
    await writeFile(executable, bytes);

    await saveMetadata({ ...metadata, version: "0.0.0" });
    await assert.rejects(verifyReviewedRuntime(root), /metadata is invalid/);

    await saveMetadata({ ...metadata, executable: "../outside.exe" });
    await assert.rejects(verifyReviewedRuntime(root), /escapes its distribution directory/);

    await saveMetadata(metadata);
    await writeFile(path.join(directory, "path.txt"), "other.exe");
    await assert.rejects(verifyReviewedRuntime(root), /does not match the reviewed runtime/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
