"""Keep city-level destinations and resolve older GeoNames places to their parent cities."""

import argparse
import gzip
import json
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from zipfile import ZipFile

from opencc import OpenCC
from pypinyin import lazy_pinyin
from shapely import Point, STRtree, make_valid
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "server/data/cities.json.gz"
SIMPLIFIED = OpenCC("t2s")
DOMESTIC = {"CN", "HK", "MO", "TW"}
MUNICIPALITIES = {"110000", "120000", "310000", "500000"}
SYNTHETIC_ID_BASE = 1_000_000_000


@dataclass(frozen=True)
class City:
    country: str
    code: str
    name: str
    region: str
    province: str

    @property
    def short_name(self):
        return self.name.removesuffix("市")

    @property
    def pinyin(self):
        return " ".join(lazy_pinyin(self.short_name))


def mainland(archive_path):
    with ZipFile(archive_path) as archive:
        path = next(name for name in archive.namelist() if Path(name).name == "cn_district.geojson")
        with archive.open(path) as source:
            features = json.load(source)["features"]
    for entry in features:
        props = entry["properties"]
        province = str(props["province_adcode"])
        if province.startswith(("71", "81", "82")) or not entry["geometry"]:
            continue
        province_name = props["province_name"]
        region = (
            province_name.removesuffix("省")
            .removesuffix("维吾尔自治区").removesuffix("壮族自治区").removesuffix("回族自治区")
            .removesuffix("自治区")
        )
        prefecture = str(props["city_adcode"])
        prefecture_name = props["city_name"]
        district = str(props["district_adcode"])
        district_name = props["district_name"]
        if province in MUNICIPALITIES:
            city = City("CN", province, province_name, "", province)
        elif district_name.endswith("市") or prefecture[2:4] == "90":
            city = City("CN", district, district_name, region, province)
        else:
            city = City("CN", prefecture, prefecture_name, region, province)
        yield city, shape(entry["geometry"])


def taiwan(path):
    for entry in json.loads(path.read_text(encoding="utf-8"))["features"]:
        props = entry["properties"]
        county = SIMPLIFIED.convert(props["COUNTYNAME"]).replace("臺", "台")
        town = SIMPLIFIED.convert(props["TOWNNAME"]).replace("臺", "台")
        town_code = props["TOWNCODE"]
        county_code = town_code[:5]
        if not entry["geometry"]:
            continue
        if town.endswith("市") and county.endswith("县"):
            city = City("TW", town_code, town, county, county_code)
        else:
            city = City("TW", county_code, county, "", county_code)
        yield city, shape(entry["geometry"])


def find_area(row, areas, tree):
    point = Point(row[7], row[6])
    indices = tree.query(point, predicate="intersects")
    if len(indices):
        return areas[min(indices, key=lambda index: tree.geometries[index].area)]
    # Some older GeoNames coordinates are just off the coastline or outside a simplified boundary.
    indices = tree.query_nearest(point, max_distance=.08)
    return areas[indices[0]] if len(indices) else None


def names(values):
    return {
        "".join(char for char in unicodedata.normalize("NFKD", SIMPLIFIED.convert(value).lower()) if char.isalnum())
        for value in values if value
    }


def city_row(city, old_rows, polygons, region_codes):
    local = city.short_name
    pinyin = city.pinyin
    official = names([city.name, local])
    spellings = names([pinyin, pinyin + (" shi" if city.name.endswith("市") else "")])
    exact = [row for row in old_rows if names(row[1:3]) & (official | spellings)]
    if exact:
        old = max(exact, key=lambda row: (bool(names(row[1:2]) & spellings), row[8], -row[0]))
        identifier, roman, _, _, _, codes, lat, lon, population, aliases = old
    else:
        identifier = SYNTHETIC_ID_BASE + int(city.code)
        roman = pinyin.title()
        point = max(polygons, key=lambda geometry: geometry.area).representative_point()
        lat, lon = round(point.y, 5), round(point.x, 5)
        codes = region_codes.get((city.country, city.region), ())
        population, aliases = 0, []
    codes = list(dict.fromkeys([*codes, city.code, city.province]))
    aliases = list(dict.fromkeys(entry for entry in [*aliases, city.name, pinyin] if entry not in {local, roman}))
    return [identifier, roman, local, city.country, city.region, codes, lat, lon, population, aliases]


def classify(rows, boundaries):
    city_polygons = defaultdict(list)
    old_by_city = defaultdict(list)
    region_codes = {}
    unmatched = []
    for country, parts in boundaries.items():
        areas, polygons = zip(*parts)
        tree = STRtree([polygon if polygon.is_valid else make_valid(polygon) for polygon in polygons])
        for city, polygon in parts:
            city_polygons[city].append(polygon)
        for row in rows:
            if row[3] != country:
                continue
            region_codes[country, row[4]] = row[5]
            city = find_area(row, areas, tree)
            if city:
                old_by_city[city].append(row)
            else:
                unmatched.append(row)

    output = [row for row in rows if row[3] not in DOMESTIC]
    for city, polygons in sorted(city_polygons.items(), key=lambda item: (item[0].country, item[0].code)):
        old_rows = old_by_city[city]
        primary = city_row(city, old_rows, polygons, region_codes)
        output.append(primary)
        output.extend([*row, primary[0]] for row in old_rows if row[0] != primary[0])

    for country, label in [("HK", "香港"), ("MO", "澳门")]:
        old_rows = [row for row in rows if row[3] == country]
        primary = max(old_rows, key=lambda row: (row[2] == label, row[8]))
        output.append(primary)
        output.extend([*row, primary[0]] for row in old_rows if row[0] != primary[0])
    output.extend([*row, None] for row in unmatched)
    return output, unmatched


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mainland_boundaries", type=Path, help="amap-shp geojson.zip with WGS84 district boundaries")
    parser.add_argument("taiwan_townships", type=Path, help="Taiwan township boundaries in GeoJSON")
    parser.add_argument("--source-index", type=Path, default=INDEX)
    args = parser.parse_args()
    rows = json.loads(gzip.decompress(args.source_index.read_bytes()))
    if any(len(row) > 10 for row in rows):
        raise SystemExit("Start from the original city index before classifying its city tiers.")
    output, unmatched = classify(rows, {"CN": list(mainland(args.mainland_boundaries)), "TW": list(taiwan(args.taiwan_townships))})
    identifiers = {row[0] for row in output}
    if len(identifiers) != len(output) or not {row[0] for row in rows} <= identifiers:
        raise SystemExit("The city tier index must preserve unique existing ids.")
    encoded = json.dumps(output, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    INDEX.write_bytes(gzip.compress(encoded, compresslevel=6, mtime=0))
    cities = Counter(row[3] for row in output if row[3] in DOMESTIC and len(row) == 10)
    print(f"Public city-level entries: {dict(cities)}")
    print(f"Previous points requiring review: {len(unmatched)}")
    for row in unmatched:
        print(row[:8])
