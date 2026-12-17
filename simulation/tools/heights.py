"""Merge Google Open Buildings 2.5D Temporal, 2023, into OSM footprints.
Run after tools/import.ts with the directory containing the two GeoTIFFs.
Dependencies: rasterio, numpy, pyproj, shapely >= 2.
"""
import json
import sys
from pathlib import Path
import numpy as np
import pyproj
import rasterio
from rasterio.windows import Window
from shapely import Polygon, contains_xy

root = Path(sys.argv[1])
to_utm = pyproj.Transformer.from_crs(4326, 32643, always_xy=True)
rasters = []
for name, start, stop in [('ydbp6MFK7Vw', 41, 49), ('uFgpTUI6ToU', 0, 2)]:
    with rasterio.open(root / f'tile_{name}.tif') as src:
        assert src.descriptions[1:] == ('building_height', 'building_presence')
        assert src.crs.to_epsg() == 32643 and src.res == (0.5, 0.5)
        window = Window(start*512, 9*512, min(stop*512, src.width)-start*512, 10*512)
        rasters.append((src.window_bounds(window), src.read((2, 3), window=window)))

def sample(points):
    poly = Polygon([to_utm.transform(*p) for p in points])
    inner = poly.buffer(-0.7)
    if inner.is_empty:
        inner = poly
    x0, y0, x1, y1 = inner.bounds
    pixels = []
    for (left, bottom, right, top), (height, presence) in rasters:
        if x1 < left or x0 > right or y0 > top or y1 < bottom:
            continue
        col = np.arange(max(0, int(2*(x0-left))), min(height.shape[1], int(2*(x1-left))+1))
        row = np.arange(max(0, int(2*(top-y1))), min(height.shape[0], int(2*(top-y0))+1))
        mask = contains_xy(inner, left+.25+col*.5, top-.25-row[:,None]*.5)
        h = height[np.ix_(row,col)]
        valid = mask & (presence[np.ix_(row,col)] >= .5) & (h >= 2.5)
        pixels.extend(h[valid])
    if len(pixels) >= 16:
        return round(float(np.median(pixels)), 1)

data_path = Path('data/hsr.json')
data = json.loads(data_path.read_text())
for block in data['buildings']:
    if block['heightSource'] != 'assumed' or block['kind'] in ['shelter', 'roof', 'hut', 'shed', 'garage']:
        continue
    h = sample(block['p'])
    if h is not None:
        block.update(heightM=h, floors=max(1,round(h/3.2)), heightSource='ob-2023')
data_path.write_text(json.dumps(data,separators=(',',':'),ensure_ascii=False))
