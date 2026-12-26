import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

import { bmp24, FONT_FILES } from "../build/art/pixel-scene.mjs";
import { GOLD, LOGO_MARK, logoTako, logoTile, svg } from "../build/logo.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const png = (source, size) => new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();

function write(path, bytes) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes);
  console.log(path);
}

// apple's macOS icon grid: the artwork is an 824 px rounded square centred in 1024
const MAC = svg(1024, 1024, `<title>Tako</title>${logoTile({ size: 824, x: 100, y: 100, radius: 185 })}`);
const macPng = (size) => png(MAC, size);
const FULL = svg(1024, 1024, logoTile());
const FAVICON = svg(32, 32, `<title>Tako</title>${logoTile({ size: 32, radius: 4 })}`);

write("build/icon.svg", `${MAC}\n`);
write("build/icon-1024.png", png(MAC, 1024));
write("apps/desktop/resources/app-icon.png", png(MAC, 1024));

// icns: a magic and a length, then each png under the four-letter type macOS reads that size from
function icns(images) {
  const blocks = images.flatMap(({ type, data }) => {
    const head = Buffer.alloc(8);
    head.write(type, "latin1");
    head.writeUInt32BE(data.length + 8, 4);
    return [head, data];
  });
  const head = Buffer.alloc(8);
  head.write("icns", "latin1");
  head.writeUInt32BE(8 + blocks.reduce((sum, block) => sum + block.length, 0), 4);
  return Buffer.concat([head, ...blocks]);
}
write("build/icon.icns", icns([["icp4", 16], ["icp5", 32], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024]].map(([type, size]) => ({ type, data: macPng(size) }))));

// an Icon Composer document (macOS 26+): the system masks the full-bleed layers into its own squircle and draws the dark,
// tinted and clear appearances from them; build/icon.icns stays as the icon on older macOS and on the dmg volume
write("build/icon.icon/Assets/tako.svg", `${svg(1024, 1024, logoTako())}\n`);
const group = (name, images, shadow) => ({
  layers: [{ glass: false, "image-name-specializations": images, name }],
  name,
  shadow: { kind: shadow, opacity: 0.5 },
  specular: false,
  translucency: { enabled: false, value: 0.5 },
});
const srgb = (hex) => `srgb:${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(5)).join(",")},1.00000`;
write("build/icon.icon/icon.json", `${JSON.stringify({
  fill: { solid: srgb(GOLD) },
  groups: [group("Tako", [{ value: "tako.svg" }], "neutral")],
  "supported-platforms": { squares: ["macOS"] },
}, null, 2)}\n`);

// png-in-ico: a 6 byte header, a 16 byte entry per image, then the pngs; 256 is written as 0
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    head[at] = size >= 256 ? 0 : size;
    head[at + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((image) => image.data)]);
}
write("build/icon.ico", ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: macPng(size) }))));

// a macOS template image: only its alpha is read, the system paints it to match the menu bar
const trayTemplate = svg(600, 600, `<clipPath id="tray"><rect width="600" height="600" rx="120"/></clipPath><path clip-path="url(#tray)" fill="#000" fill-rule="evenodd" d="${LOGO_MARK}"/>`);
write("apps/desktop/resources/trayTemplate.png", png(trayTemplate, 16));
write("apps/desktop/resources/trayTemplate@2x.png", png(trayTemplate, 32));

const TRAY = svg(1024, 1024, logoTile({ radius: 230 }));
write("apps/desktop/resources/tray.ico", ico([16, 20, 24, 28, 32, 40, 48].map((size) => ({ size, data: png(TRAY, size) }))));
write("apps/desktop/resources/tray.png", png(TRAY, 20));

write("apps/web/public/app-icon.svg", `${FAVICON}\n`);
write("apps/web/public/app-icon-192.png", png(FULL, 192));
write("apps/web/public/app-icon-512.png", png(FULL, 512));
write("apps/web/public/apple-touch-icon.png", png(FULL, 180));

const poster = (width, height, tako, words = "") => svg(width, height, `<rect width="${width}" height="${height}" fill="${GOLD}"/>${logoTako(tako)}`
  + `<text x="${width / 2}" y="104" font-family="General Sans Semibold" font-size="28" fill="#000" text-anchor="middle">${words}</text>`);
const bmp = (source) => bmp24(new Resvg(source, { font: { fontFiles: FONT_FILES, loadSystemFonts: false } }).render());
const SIDEBAR_TAKO = { size: 190, x: 0, y: 150 };
write("build/installerSidebar.bmp", bmp(poster(164, 314, SIDEBAR_TAKO, "hi!")));
write("build/uninstallerSidebar.bmp", bmp(poster(164, 314, SIDEBAR_TAKO, "see you!")));
write("build/installerHeader.bmp", bmp(poster(150, 57, { size: 64, x: 92, y: 2 })));
