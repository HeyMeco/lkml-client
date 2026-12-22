import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arch } from "electron-builder";

// Without SIGN=1 the Mac app is signed ad hoc, which only suits your own machine.
// With it, electron-builder uses your Developer ID certificate and notarizes (see README).
const sign = process.env.SIGN === "1";
const ABI = { darwin: "", win32: "-msvc", linux: "-gnu" };

/** npm installs the keychain module for this machine only. Fetches the target's, checked against package-lock.json. */
function keychainModule({ electronPlatformName: os, arch, packager }) {
  const root = packager.projectDir;
  const path = `node_modules/@napi-rs/keyring-${os}-${Arch[arch]}${ABI[os]}`;
  if (existsSync(join(root, path))) return;
  const { version, integrity } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages[path];
  const dir = mkdtempSync(join(tmpdir(), "keyring-"));
  try {
    const [got] = Object.values(JSON.parse(execFileSync("npm", ["pack", `${path.slice("node_modules/".length)}@${version}`, "--json", "--pack-destination", dir], { cwd: root, encoding: "utf8", shell: process.platform === "win32" })));
    if (got.integrity !== integrity) throw new Error(`${path} does not match package-lock.json`);
    execFileSync("tar", ["-xzf", got.filename], { cwd: dir });
    cpSync(join(dir, "package"), join(root, path), { recursive: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// Both processors, unless --x64 or --arm64 asks for one. electron-builder ignores those flags for targets listed here.
const asked = ["x64", "arm64"].filter((a) => process.argv.includes(`--${a}`));
const arch = asked.length ? asked : ["x64", "arm64"];
const linux = process.argv.includes("--linux") || (process.platform === "linux" && !process.argv.some((a) => a === "--win" || a === "--mac"));
if (linux && process.argv.some((a) => a === "--win" || a === "--mac")) throw new Error("Build Linux packages on their own");
// Leaves out the keychain modules of the other targets.
const only = (target) => [`!node_modules/@napi-rs/keyring-!(${target})/**`];

/** @type {import("electron-builder").Configuration} */
export default {
  appId: "com.heymeco.lkml-client",
  // Linux installs to /opt/<productName>, and Chromium's sandbox helper cannot start from a path with a space.
  productName: linux ? "lkml-client" : "LKML Client",
  artifactName: "LKML-Client-${version}-${os}-${arch}.${ext}",
  directories: { output: "release", buildResources: "electron" },
  // Everything is bundled into dist/ and out/. Only the native keychain module is needed from node_modules.
  files: ["package.json", "dist/index.html", "dist/icon.svg", "dist/assets", "out", "!node_modules/**", "node_modules/@napi-rs/**"],
  npmRebuild: false, // the keychain module is prebuilt
  beforePack: keychainModule,
  electronLanguages: ["en", "en-US"],
  protocols: [{ name: "LKML Client", schemes: ["lkml-client"] }],
  electronFuses: {
    // The app holds your mail password, so no other program may borrow its identity to run code.
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: "public.app-category.developer-tools",
    icon: "electron/icon.png",
    target: ["dmg"],
    files: only("darwin-${arch}"),
    identity: sign ? undefined : "-",
    hardenedRuntime: sign,
    notarize: sign,
    entitlements: "electron/entitlements.plist",
    entitlementsInherit: "electron/entitlements.plist",
  },
  win: { icon: "electron/icon.png", target: [{ target: "nsis", arch }], files: only("win32-${arch}-msvc") },
  nsis: { buildUniversalInstaller: false }, // one smaller installer per processor
  linux: {
    category: "Development",
    icon: "electron/icon.png",
    target: [{ target: "AppImage", arch }, { target: "deb", arch }],
    files: only("linux-${arch}-gnu"),
    maintainer: "HeyMeco <HeyMeco@users.noreply.github.com>",
    syncDesktopName: true,
    desktop: { entry: { Name: "LKML Client" } },
  },
  deb: {
    // electron-builder's list, plus libgbm1 and libasound2, which Electron also links against.
    depends: ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0", "libgbm1", "libasound2t64 | libasound2"],
  },
  toolsets: { appimage: "1.0.3" }, // the older default starts the app with --no-sandbox
};
