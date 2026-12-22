import { exec } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const ref = await readFile(
  new URL("../_/ec2/open-sans-ref.txt", import.meta.url),
  "utf8",
);
const source = `https://raw.githubusercontent.com/googlefonts/opensans/${ref.trim()}/fonts/ttf`;
const FONT_URL = [
  `${source}/OpenSans-Bold.ttf`,
  `${source}/OpenSans-Italic.ttf`,
  `${source}/OpenSans-Regular.ttf`,
];
const FONTS_DIR = join("fonts", "fonts", "Open_Sans");

console.log(FONTS_DIR);

async function downloadFonts() {
  await mkdir(FONTS_DIR, { recursive: true });

  for (const font of FONT_URL) {
    const response = await fetch(font);
    if (!response.ok) {
      throw new Error(`Failed to download font: ${response.status}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const fontFileName = font.split("/").pop();
    const FONT_PATH = join(FONTS_DIR, fontFileName ?? "OpenSans.ttf");
    await writeFile(FONT_PATH, Buffer.from(arrayBuffer));
  }
}

await downloadFonts();

console.log("Fonts downloaded successfully.");

const execAsync = promisify(exec);

const tarFile = join("bin", "fonts.tar");
await execAsync(`tar -cf ${tarFile} -C fonts fonts.conf fonts`);

console.log(`Fonts folder archived to ${tarFile}`);

const brotliFile = `${tarFile}.br`;
await execAsync(`brotli --best --force --rm --output=${brotliFile} ${tarFile}`);

console.log(`Tar file compressed to ${brotliFile}`);
