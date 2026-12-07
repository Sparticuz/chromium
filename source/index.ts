import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  applyLambdaEnvironment,
  downloadAndExtract,
  isRunningInAmazonLinux2023,
  isValidUrl,
} from "./helper.js";
import { inflate } from "./lambdafs.js";
import { getBinPath } from "./paths.js";

const nodeMajorVersion = Number.parseInt(
  process.versions.node.split(".", 1)[0] ?? "",
);

// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- This class is used to group related static methods together, and it is not meant to be instantiated
class Chromium {
  /**
   * Returns a list of additional Chromium flags recommended for serverless environments.
   * The canonical list of flags can be found on https://peter.sh/experiments/chromium-command-line-switches/.
   * Most of below can be found here: https://github.com/GoogleChrome/chrome-launcher/blob/main/docs/chrome-flags-for-tools.md
   */
  static get args(): string[] {
    const chromiumFlags = [
      "--ash-no-nudges", // Avoids blue bubble "user education" nudges (eg., "… give your browser a new look", Memory Saver)
      "--disable-domain-reliability", // Disables Domain Reliability Monitoring, which tracks whether the browser has difficulty contacting Google-owned sites and uploads reports to Google.
      "--disable-print-preview", // https://source.chromium.org/search?q=lang:cpp+symbol:kDisablePrintPreview&ss=chromium
      "--disk-cache-size=33554432", // https://source.chromium.org/search?q=lang:cpp+symbol:kDiskCacheSize&ss=chromium Forces the maximum disk space to be used by the disk cache, in bytes.
      "--no-default-browser-check", // Disable the default browser check, do not prompt to set it as such. (This is already set by Playwright, but not Puppeteer)
      "--no-pings", // Don't send hyperlink auditing pings
      "--font-render-hinting=none", // https://github.com/puppeteer/puppeteer/issues/2410#issuecomment-560573612
    ];
    const chromiumDisableFeatures = [
      "AudioServiceOutOfProcess",
      "IsolateOrigins",
      "site-per-process", // Disables OOPIF. https://www.chromium.org/Home/chromium-security/site-isolation
    ];
    const chromiumEnableFeatures = ["SharedArrayBuffer"];

    const graphicsFlags = [
      "--ignore-gpu-blocklist", // https://source.chromium.org/search?q=lang:cpp+symbol:kIgnoreGpuBlocklist&ss=chromium
      "--in-process-gpu", // Saves some memory by moving GPU process into a browser process thread
    ];

    // https://chromium.googlesource.com/chromium/src/+/main/docs/gpu/swiftshader.md
    if (this.graphics) {
      graphicsFlags.push(
        // As the unsafe WebGL fallback, SwANGLE (ANGLE + SwiftShader Vulkan)
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
      );
    } else {
      graphicsFlags.push("--disable-webgl");
    }

    const insecureFlags = [
      "--allow-running-insecure-content", // https://source.chromium.org/search?q=lang:cpp+symbol:kAllowRunningInsecureContent&ss=chromium
      "--disable-setuid-sandbox", // Lambda runs as root, so this is required to allow Chromium to run as root
      "--disable-site-isolation-trials", // https://source.chromium.org/search?q=lang:cpp+symbol:kDisableSiteIsolation&ss=chromium
      "--disable-web-security", // https://source.chromium.org/search?q=lang:cpp+symbol:kDisableWebSecurity&ss=chromium
    ];

    const headlessFlags = [
      "--headless='shell'", // We only support running chrome-headless-shell
      "--no-sandbox", // https://source.chromium.org/search?q=lang:cpp+symbol:kNoSandbox&ss=chromium
      "--no-zygote", // https://source.chromium.org/search?q=lang:cpp+symbol:kNoZygote&ss=chromium
    ];

    return [
      ...chromiumFlags,
      `--disable-features=${[...chromiumDisableFeatures].join(",")}`,
      `--enable-features=${[...chromiumEnableFeatures].join(",")}`,
      ...graphicsFlags,
      ...insecureFlags,
      ...headlessFlags,
    ];
  }

  /**
   * Returns whether the graphics stack is enabled or disabled
   * @returns boolean
   */
  public static get graphics() {
    return this.graphicsMode;
  }

  /**
   * Sets whether the graphics stack is enabled or disabled.
   * @param true means the stack is enabled. WebGL will work.
   * @param false means that the stack is disabled. WebGL will not work.
   * @default true
   */
  public static set setGraphicsMode(value: boolean) {
    if (typeof value !== "boolean") {
      throw new TypeError(
        `Graphics mode must be a boolean, you entered '${String(value)}'`,
      );
    }
    this.graphicsMode = value;
  }

  /**
   * If true, the graphics stack and webgl is enabled,
   * If false, webgl will be disabled.
   * (If false, the swiftshader.tar.br file will also not extract)
   */
  private static graphicsMode = true;

  /**
   * Inflates the included version of Chromium
   * @param input The location of the `bin` folder
   * @returns The path to the `chromium` binary
   */
  static async executablePath(input?: string): Promise<string> {
    /**
     * If the `chromium` binary already exists in /tmp/chromium, return it.
     */
    if (existsSync(join(tmpdir(), "chromium"))) {
      return join(tmpdir(), "chromium");
    }

    /**
     * If input is a valid URL, download and extract the file. It will extract to /tmp/chromium-pack
     * and executablePath will be recursively called on that location, which will then extract
     * the brotli files to the correct locations
     */
    if (input && isValidUrl(input)) {
      return this.executablePath(await downloadAndExtract(input));
    }

    /**
     * If input is defined, use that as the location of the brotli files,
     * otherwise, the default location is ../../bin.
     * A custom location is needed for workflows that using custom packaging.
     */
    input ??= getBinPath();

    if (!existsSync(input)) {
      throw new Error(
        `The input directory "${input}" does not exist. ` +
          "If you are using a bundler (esbuild, webpack, etc.), you must " +
          "externalize @sparticuz/chromium so it is not relocated. " +
          "See: https://github.com/Sparticuz/chromium#bundler-configuration",
      );
    }

    // Extract the required files
    const promises = [
      inflate(join(input, "chromium.br")),
      inflate(join(input, "fonts.tar.br")),
      inflate(join(input, "swiftshader.tar.br")),
    ];
    if (isRunningInAmazonLinux2023(nodeMajorVersion)) {
      promises.push(inflate(join(input, "al2023.tar.br")));
    }

    // Await all extractions
    const result = await Promise.all(promises);
    // Returns the first result of the promise, which is the location of the `chromium` binary
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- We know that result will have at least one item because we are always inflating the `chromium.br` file, which is the first item in the promises array
    return result.shift()!;
  }

  /** Returns an environment for the browser launcher without modifying process.env. */
  static launchEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env = { ...baseEnv };
    if (isRunningInAmazonLinux2023(nodeMajorVersion)) {
      applyLambdaEnvironment(join(tmpdir(), "al2023", "lib"), env);
    }
    return env;
  }
}

export { setupLambdaEnvironment } from "./helper.js";
export { inflate } from "./lambdafs.js";
export default Chromium;
