// Draws the pictures and writes them to src/art/ (committed): node art/render.mjs [name ...]
// The app icons are cut from art/icon.webp: ffmpeg -i art/icon.webp -vf scale=N:N public/<name>.png
// (icon-192, icon-512, icon-maskable-512, and apple-touch-icon at 180).
// Needs a local Chrome (CHROME=/path to override); nothing is downloaded.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.OUT ?? join(here, "../src/art");
const only = process.argv.slice(2);
await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath:
    process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--allow-file-access-from-files"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(pathToFileURL(join(here, "blank.html")).href);
  const jobs = await page.evaluate(async () => {
    const [brush, school, spots] = await Promise.all(
      ["brush", "school", "spots"].map((f) => import("./" + f + ".js")),
    );
    window.brush = brush;
    window.pictures = { ...school.LAYERS, ...spots.SPOTS, ...spots.EXTRAS };
    window.scene = Object.entries(school.LAYERS).map(([name, p]) => ({
      name,
      box: p.box,
      frames: p.frames ?? 1,
    }));
    return Object.entries(window.pictures).map(([name, p]) => [name, p.box, p.frames ?? 1]);
  });
  // Where /login puts each layer, bottom to top.
  await writeFile(
    join(out, "scene.json"),
    JSON.stringify(await page.evaluate(() => window.scene), null, 2) + "\n",
  );
  for (const [name, box, frames] of jobs) {
    if (only.length && !only.includes(name)) continue;
    const data = await page.evaluate(
      async (name, frames) => {
        const { brush, pictures } = window;
        const { box, draw, opaque } = pictures[name];
        const [x, y, w, h] = box;
        const strip = brush.layer(w * frames, h); // frames side by side
        for (let frame = 0; frame < frames; frame++) {
          brush.seed([...name].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) + frame);
          const one = brush.layer(w, h);
          one.translate(-x, -y);
          draw(one, frame);
          strip.drawImage(one.canvas, frame * w, 0, w, h);
        }
        const blob = await strip.canvas.convertToBlob({
          type: "image/webp",
          quality: opaque ? 0.8 : h < 50 ? 1 : 0.72, // thin strokes smear when compressed
        });
        const reader = new FileReader();
        reader.readAsDataURL(blob);
        await new Promise((done) => (reader.onload = done));
        return reader.result.split(",")[1];
      },
      name,
      frames,
    );
    const bytes = Buffer.from(data, "base64");
    await writeFile(join(name === "icon" ? here : out, name + ".webp"), bytes);
    console.log(name, box.join(","), frames, Math.round(bytes.length / 1024) + "KB");
  }
} finally {
  await browser.close();
}
