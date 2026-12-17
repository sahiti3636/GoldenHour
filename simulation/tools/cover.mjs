import { fromUrl } from 'geotiff';
import fs from 'node:fs';
const t = await fromUrl(
  'https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N12E075_Map.tif',
);
const im = await t.getImage();
console.log(im.getBoundingBox(), im.getResolution());
const x = Math.floor((77.6405108 - 75) * 12000) - 124,
  y = Math.floor((15 - 12.9110991) * 12000) - 124;
const [px] = await im.readRasters({ window: [x, y, x + 248, y + 248] });
console.log(
  x,
  y,
  px.length,
  [...new Set(px)].map((v) => [v, px.filter((i) => i === v).length]),
);
fs.writeFileSync('data/cover.json', JSON.stringify({ x, y, data: Buffer.from(px).toString('base64') }));
