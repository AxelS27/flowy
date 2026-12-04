// Renders build/icon.svg into crisp multi-size PNGs and packs build/icon.ico + public/icon.png.
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("@playwright/test");

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function packIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(entries.length * 16);
  let offset = header.length + dir.length;

  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, base);
    dir.writeUInt8(size >= 256 ? 0 : size, base + 1);
    dir.writeUInt8(0, base + 2); // color palette
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const svg = fs.readFileSync(path.join(root, "build", "icon.svg"), "utf8");
  let browser;
  try {
    browser = await chromium.launch({ channel: "msedge" });
  } catch {
    browser = await chromium.launch({ channel: "chrome" });
  }
  try {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">${svg}</body></html>`,
    );

    const png512 = await page.screenshot({ type: "png", omitBackground: true });
    fs.writeFileSync(path.join(root, "build", "icon.png"), png512);
    fs.writeFileSync(path.join(root, "public", "icon.png"), png512);

    const icoEntries = [];
    for (const size of ICO_SIZES) {
      await page.setViewportSize({ width: size, height: size });
      await page.evaluate((s) => {
        const el = document.querySelector("svg");
        if (el) {
          el.setAttribute("width", String(s));
          el.setAttribute("height", String(s));
        }
      }, size);
      const png = await page.screenshot({ type: "png", omitBackground: true });
      icoEntries.push({ size, png });
    }

    const ico = packIco(icoEntries);
    fs.writeFileSync(path.join(root, "build", "icon.ico"), ico);
    console.log("Generated build/icon.png, public/icon.png, and build/icon.ico (" + ico.length + " bytes)");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
