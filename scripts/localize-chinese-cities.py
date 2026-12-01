"""Add simplified labels to the GeoNames index, including world capitals and major cities."""

import argparse
import csv
import gzip
import json
import math
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile, is_zipfile

from opencc import OpenCC
from pypinyin import lazy_pinyin


ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "server/data/cities.json.gz"
CHINESE_REGIONS = {"CN", "HK", "MO", "TW"}
MAJOR_CITY_POPULATION = 500_000
CAPITAL_FEATURES = {"PPLC", "PPLCD"}
# Includes the judicial capital of South Africa and separate seats of government.
GOVERNMENT_SEATS = {935048, 1018725, 2394819, 2747373, 3911925, 6697380, 7266440}
WORLD_LABEL_FIXES = {
    1566083: "胡志明市",
    285787: "科威特城",
    292223: "迪拜",
    745044: "伊斯坦布尔",
    2960316: "卢森堡市",
    3530597: "墨西哥城",
    3598132: "危地马拉城",
    3703443: "巴拿马城",
}
HAN = re.compile(r"^[\u3400-\u9fff]{2,16}$")
DMS = re.compile(r"""(\d+(?:\.\d+)?)°\s*(?:(\d+(?:\.\d+)?)[′']\s*)?(?:(\d+(?:\.\d+)?)[″"]\s*)?([NSEW])""")
SIMPLIFIED = OpenCC("t2s")
NAME_OVERRIDES = {
    1797121: "揭阳",
    7283386: "常熟",
    7602670: "诸城",
    11185299: "中新天津生态城",
    12492660: "龙陵县",
    12492662: "绵竹",
    12492669: "平武县",
    13308620: "宝安区",
    13405906: "罗湖区",
}


def key(value):
    return "".join(char for char in unicodedata.normalize("NFKD", value.lower()) if char.isalnum())


def pinyin(value):
    return "".join(lazy_pinyin(value, errors="ignore"))


def chinese_names(names):
    return [name for name in names if HAN.fullmatch(name)]


def label_from(names):
    labels = chinese_names(names)
    has_city_suffix = [name.removesuffix("市") for name in labels if name.endswith("市")]
    return next(iter(has_city_suffix or labels), "")


def tagged_chinese_labels(archive_path, city_ids):
    languages = {b"zh", b"zh-cn", b"zh-hans", b"zh-hant", b"zh-tw", b"zh-hk"}
    city_ids = {str(city_id).encode(): city_id for city_id in city_ids}
    matches = defaultdict(list)
    with ZipFile(archive_path) as archive, archive.open("alternateNamesV2.txt") as source:
        for line in source:
            _, raw_id, language, rest = line.split(b"\t", 3)
            if raw_id not in city_ids or language.lower() not in languages:
                continue
            language = language.lower()
            label, preferred, _, colloquial, historical, *_ = rest.rstrip(b"\r\n").split(b"\t")
            label = label.decode("utf-8")
            if HAN.fullmatch(label) and colloquial != b"1" and historical != b"1":
                priority = (preferred == b"1", language in {b"zh", b"zh-cn", b"zh-hans"})
                matches[city_ids[raw_id]].append((priority, label.removesuffix("市")))
    return {city_id: max(labels, key=lambda label: label[0])[1] for city_id, labels in matches.items()}


def world_cities(rows, directory, additional_major_cities):
    foreign = [row for row in rows if row[3] not in CHINESE_REGIONS]
    by_country = defaultdict(list)
    for row in foreign:
        by_country[row[3]].append(row)
    capitals = set(GOVERNMENT_SEATS)
    suburbs = set()
    with ZipFile(directory / "cities5000.zip") as archive, archive.open("cities5000.txt") as source:
        for line in source:
            row = line.decode("utf-8").split("\t", 9)
            if row[7] in CAPITAL_FEATURES:
                capitals.add(int(row[0]))
            if row[7] == "PPLX":
                suburbs.add(int(row[0]))
    for line in (directory / "countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        columns = line.split("\t")
        country, capital = columns[0], key(columns[5])
        if not capital:
            continue
        candidates = by_country[country]
        matched = [row for row in candidates if key(row[1]) == capital]
        if not matched:
            matched = [row for row in candidates if any(key(alias) == capital for alias in row[9])]
        if matched:
            capitals.add(max(matched, key=lambda row: (row[0] in capitals, row[8]))[0])
    named = capitals | {int(city_id) for city_id in additional_major_cities}
    return {row[0] for row in foreign if row[0] in named or (row[8] >= MAJOR_CITY_POPULATION and row[0] not in suburbs)}


def translated_names(table):
    labels = defaultdict(list)
    if not table.exists():
        return labels
    with table.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            label = row["中文名稱"].strip()
            if not HAN.fullmatch(label):
                continue
            coordinates = {}
            for degrees, minutes, seconds, direction in DMS.findall(row["經緯坐標"]):
                value = float(degrees) + float(minutes or 0) / 60 + float(seconds or 0) / 3600
                coordinates[direction] = value
            if not ({"N", "S"} & coordinates.keys() and {"E", "W"} & coordinates.keys()):
                continue
            lat = coordinates.get("N", -coordinates.get("S", 0))
            lon = coordinates.get("E", -coordinates.get("W", 0))
            spelling = key(re.sub(r"\[[^\]]*\]", "", row["英文名稱"]))
            labels[spelling].append((lat, lon, label))
    return labels


def translated_label(row, translations):
    lat, lon = row[6:8]
    longitude_scale = math.cos(math.radians(lat))
    closest = (.35, "")
    for name in [row[1], *row[9]]:
        for north, east, label in translations.get(key(name), ()):
            distance = math.hypot(north - lat, (east - lon) * longitude_scale)
            if distance < closest[0]:
                closest = (distance, label)
    return closest[1]


def localize_world(rows, targets, tagged, translations, supplements):
    unresolved = []
    for row in rows:
        if row[0] not in targets:
            continue
        city_id, name, local, country, region, _, _, _, _, aliases = row
        label = WORLD_LABEL_FIXES.get(city_id) or local or tagged.get(city_id) or label_from(aliases)
        label = label or translated_label(row, translations) or supplements.get(str(city_id))
        if not label:
            unresolved.append((city_id, name, country, region))
            continue
        label = SIMPLIFIED.convert(label)
        variants = [*aliases, local, tagged.get(city_id), pinyin(label)]
        variants.extend(SIMPLIFIED.convert(alias) for alias in chinese_names(aliases))
        row[2] = label
        row[9] = list(dict.fromkeys(alias for alias in variants if alias and alias not in {name, label}))
    return unresolved


def geonames_labels(directory, country, missing):
    keys = {key(name) for row in missing.values() for name in [row[1], *row[9]] if len(key(name)) >= 3}
    direct = {}
    nearby = defaultdict(list)
    with ZipFile(directory / f"{country}.zip") as archive, archive.open(f"{country}.txt") as source:
        for line in source:
            row = line.decode("utf-8").rstrip("\r\n").split("\t")
            city_id = int(row[0])
            if row[6] != "P" and city_id not in missing:
                continue
            matched = {key(row[1]), key(row[2])} & keys
            if not matched and city_id not in missing:
                continue
            chinese = label_from([row[1], *row[3].split(",")])
            if not chinese:
                continue
            label = SIMPLIFIED.convert(chinese)
            if city_id in missing:
                direct[city_id] = label
            for name in matched:
                nearby[name].append((float(row[4]), float(row[5]), row[10], label))
    return direct, nearby


def area_labels(table):
    labels = defaultdict(set)
    with table.open(encoding="utf-8-sig", newline="") as source:
        rows = list(csv.DictReader(source))
    provinces = {row["id"][:2]: SIMPLIFIED.convert(row["name"]) for row in rows if row["deep"] == "0"}
    special_regions = {"香港": "HK", "澳门": "MO", "台湾": "TW"}
    for row in rows:
        if row["deep"] == "0":
            continue
        province = provinces.get(row["id"][:2], "")
        region = special_regions.get(province, province)
        label = SIMPLIFIED.convert(row["name"])
        if not HAN.fullmatch(label):
            continue
        full_name = SIMPLIFIED.convert(row["ext_name"])
        for name in {key(row["pinyin"]), pinyin(label), pinyin(full_name)} - {""}:
            labels[(region, name)].add(label)
    return labels


def hong_kong_labels(directory):
    places = json.loads((directory / "hk-places.geojson").read_text(encoding="utf-8"))["features"]
    locations = {
        entry["properties"]["GEO_NAME_ID"]: entry["geometry"]["coordinates"]
        for entry in places if entry["geometry"]
    }
    names = defaultdict(list)
    for path in sorted(directory.glob("hk-names-*.json")):
        for entry in json.loads(path.read_text(encoding="utf-8"))["features"]:
            fields = entry["attributes"]
            coordinates = locations.get(fields["GEO_NAME_ID"])
            label = fields["NAME_TC"] or ""
            if coordinates and fields["NAME_STATUS"] == "Official" and HAN.fullmatch(label):
                longitude, latitude = coordinates
                names[key(fields["NAME_EN"] or "")].append((latitude, longitude, None, SIMPLIFIED.convert(label)))
    return names


def nearby_label(row, nearby):
    _, name, _, _, _, codes, lat, lon, _, aliases = row
    province = codes[0] if codes else None
    candidates = set()
    for variant in [name, *aliases]:
        for latitude, longitude, admin_code, label in nearby.get(key(variant), ()):
            distance = math.hypot(lat - latitude, (lon - longitude) * math.cos(math.radians(lat)))
            if admin_code in {province, None} and distance <= 0.018:
                candidates.add(label)
    return next(iter(candidates)) if len(candidates) == 1 else ""


def localize(rows, directory, tagged):
    divisions = area_labels(directory / "area-4.csv")
    unresolved = []
    for country in sorted(CHINESE_REGIONS):
        local_rows = [row for row in rows if row[3] == country]
        missing = {
            row[0]: row for row in local_rows
            if row[0] not in tagged and not label_from([row[2], row[1], *row[9]])
        }
        direct, nearby = geonames_labels(directory, country, missing)
        if country == "HK" and (directory / "hk-places.geojson").exists():
            for name, places in hong_kong_labels(directory).items():
                nearby[name].extend(places)
        for row in local_rows:
            city_id, name, local, _, region, _, _, _, _, aliases = row
            label = NAME_OVERRIDES.get(city_id) or tagged.get(city_id) or local
            label = label or label_from([name, *aliases]) or direct.get(city_id)
            label = label or nearby_label(row, nearby)
            if not label:
                area = divisions.get((region if country == "CN" else country, key(name)), set())
                if len(area) == 1:
                    label = next(iter(area))
            if not label:
                unresolved.append((city_id, name, country, region))
                continue

            label = SIMPLIFIED.convert(label)
            spelling = pinyin(label)
            search_names = [*aliases, local, SIMPLIFIED.convert(local), spelling, spelling.replace("v", "u")]
            search_names.extend(SIMPLIFIED.convert(alias) for alias in chinese_names(aliases))
            row[2] = label
            row[9] = list(dict.fromkeys(alias for alias in search_names if alias and alias not in {name, label}))
    return unresolved


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory containing the GeoNames archives and area-4.csv.")
    parser.add_argument("--source-index", type=Path, default=INDEX, help="Original city index to localize.")
    parser.add_argument("--unresolved", type=Path, help="Optional path for the unresolved name report.")
    parser.add_argument("--world-only", action="store_true", help="Update only world capitals and major cities outside the domestic catalog.")
    arguments = parser.parse_args()
    records = json.loads(gzip.decompress(arguments.source_index.read_bytes()))
    world_names = json.loads(Path(__file__).with_name("world-city-translations.json").read_text(encoding="utf-8"))
    major_cities = world_names["additionalMajorCities"]
    targets = world_cities(records, arguments.directory, major_cities)
    domestic = set() if arguments.world_only else {row[0] for row in records if row[3] in CHINESE_REGIONS}
    alternate_names = arguments.directory / "alternateNamesV2.zip"
    tagged = tagged_chinese_labels(alternate_names, domestic | targets) if domestic or is_zipfile(alternate_names) else {}
    unresolved_domestic = localize(records, arguments.directory, tagged) if domestic else []
    translated = translated_names(arguments.directory / "naer-foreign-names.csv")
    unresolved_world = localize_world(records, targets, tagged, translated, {**major_cities, **world_names["translations"]})
    encoded = json.dumps(records, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    INDEX.write_bytes(gzip.compress(encoded, compresslevel=6, mtime=0))
    if arguments.unresolved:
        arguments.unresolved.write_text(json.dumps(unresolved_domestic + unresolved_world, ensure_ascii=False, indent=2), encoding="utf-8")
    if domestic:
        print(f"{len(domestic) - len(unresolved_domestic)} domestic Chinese labels; {len(unresolved_domestic)} unresolved")
    print(f"{len(targets) - len(unresolved_world)} world Chinese labels; {len(unresolved_world)} unresolved")
