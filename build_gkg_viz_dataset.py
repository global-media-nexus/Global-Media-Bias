# -*- coding: utf-8 -*-
"""
从 GKG 聚合 CSV 生成可视化用 viz_dataset.json（仅标准库 + gkg_iso3_centroids.json）：
- Source_country / Target_country 为 ISO 3166-1 alpha-3
- 情绪：Mean_Tone；配色用 sentiment = clamp(Mean_Tone/10, -1, 1)
- 新闻量：Count
- 跳过来源或目标为空、或 centroid 表中不存在的代码

用法（在 D:\\Global Media Flow 下）:
    python build_gkg_viz_dataset.py
"""

from __future__ import annotations

import csv
import glob
import json
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CENTROIDS_PATH = ROOT / "gkg_iso3_centroids.json"
OUT_PATH = ROOT / "data" / "viz_dataset.json"


def resolve_csv_paths() -> list[Path]:
    """项目根目录下全部 *.csv（按路径名排序，合并多文件）。"""
    pattern = str(ROOT / "*.csv")
    csv_files = sorted(glob.glob(pattern))
    if not csv_files:
        print("Error: 目录下未找到任何 CSV 文件！", file=sys.stderr)
        raise SystemExit(1)
    targets = [Path(p) for p in csv_files]
    print("Loading data from CSV files:")
    for p in targets:
        print(f"  - {p.name}")
    return targets


def parse_year_month_from_filename(path: Path) -> tuple[int, int] | tuple[None, None]:
    """
    从文件名中解析 YYYY_MM（例如 GKG_2026_01_xxx.csv）。
    仅接受 2000-2100 年、1-12 月。
    """
    m = re.search(r"(20\d{2})[_-](0?[1-9]|1[0-2])(?:[_-]|\.|$)", path.name)
    if not m:
        return (None, None)
    year = int(m.group(1))
    month = int(m.group(2))
    if not (2000 <= year <= 2100 and 1 <= month <= 12):
        return (None, None)
    return (year, month)


def tone_label(tone: float) -> str:
    if tone < -2.0:
        return "偏负面"
    if tone > 2.0:
        return "偏正面"
    return "中性"


def tone_to_norm(tone: float) -> float:
    return max(-1.0, min(1.0, tone / 10.0))


def clean_cell(s: str) -> str:
    s = (s or "").strip()
    if len(s) >= 2 and s.startswith('"') and s.endswith('"'):
        s = s[1:-1]
    return s.strip()


def main() -> None:
    csv_paths = resolve_csv_paths()
    for p in csv_paths:
        if not p.is_file():
            raise SystemExit(f"找不到 CSV: {p}")
    if not CENTROIDS_PATH.is_file():
        raise SystemExit(f"找不到坐标表: {CENTROIDS_PATH}")

    centroids: dict = json.loads(CENTROIDS_PATH.read_text(encoding="utf-8"))

    rows_out: list[dict] = []
    codes_seen: set[str] = set()
    skipped = 0

    required = {"Source_country", "Target_country", "Mean_Tone", "Count"}
    for csv_path in csv_paths:
        fallback_year, fallback_month = parse_year_month_from_filename(csv_path)
        if not (fallback_year and fallback_month):
            print(
                f"Warning: 文件名无法解析 YYYY_MM，已跳过 {csv_path.name}",
                file=sys.stderr,
            )
            continue
        with csv_path.open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
                raise SystemExit(f"CSV 列异常（{csv_path.name}），需要含: {required}")

            for row in reader:
                src3 = clean_cell(row.get("Source_country", "")).upper()
                tgt3 = clean_cell(row.get("Target_country", "")).upper()
                if not src3 or not tgt3:
                    skipped += 1
                    continue

                if src3 not in centroids or tgt3 not in centroids:
                    skipped += 1
                    continue

                try:
                    mean_tone = float(row["Mean_Tone"])
                except (KeyError, TypeError, ValueError):
                    skipped += 1
                    continue

                try:
                    count = int(float(row["Count"]))
                except (KeyError, TypeError, ValueError):
                    skipped += 1
                    continue

                # 按月文件模式：year/month 一律来自文件名 YYYY_MM。
                year = fallback_year
                month = fallback_month

                if not (year > 0 and 1 <= month <= 12):
                    skipped += 1
                    continue

                mwc = row.get("Mean_Word_counts")
                try:
                    mean_word_counts = float(mwc) if mwc not in (None, "") else None
                except ValueError:
                    mean_word_counts = None

                codes_seen.add(src3)
                codes_seen.add(tgt3)

                sm = centroids[src3]
                tm = centroids[tgt3]
                s2 = sm["iso2"].upper()
                t2 = tm["iso2"].upper()
                sname = sm.get("name", src3)
                tname = tm.get("name", tgt3)
                slat = float(sm["lat"])
                slon = float(sm["lon"])
                tlat = float(tm["lat"])
                tlon = float(tm["lon"])

                tone_norm = tone_to_norm(mean_tone)

                rows_out.append(
                    {
                        "id": str(uuid.uuid4()),
                        "source_iso3": src3,
                        "target_iso3": tgt3,
                        "source_iso2": s2,
                        "target_iso2": t2,
                        "source_key": src3,
                        "target_key": tgt3,
                        "source_country": f"{sname} ({src3})",
                        "reported_country": f"{tname} ({tgt3})",
                        "mean_tone": round(mean_tone, 6),
                        "sentiment": round(tone_norm, 6),
                        "sentiment_label": tone_label(mean_tone),
                        "news_volume": count,
                        "year": year,
                        "month": month,
                        "mean_word_counts": mean_word_counts,
                    }
                )

    countries: list[dict] = []
    for a3 in sorted(codes_seen):
        if a3 not in centroids:
            continue
        m = centroids[a3]
        a2 = str(m["iso2"]).upper()
        en = m.get("name", a3)
        lat = float(m["lat"])
        lon = float(m["lon"])
        countries.append(
            {
                "code": a3,
                "iso3": a3,
                "iso2": a2,
                "name_zh": f"{en} ({a3})",
                "lat": round(lat, 4),
                "lon": round(lon, 4),
            }
        )

    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source_files": [p.name for p in csv_paths],
        "files_count": len(csv_paths),
        "centroids_file": CENTROIDS_PATH.name,
        "description": "GKG 国家间聚合：Mean_Tone 为 GDELT 平均语气；Count 为记录条数；sentiment 为 Mean_Tone/10 截断至 [-1,1] 用于配色。",
        "tone_field": "Mean_Tone",
        "tone_color_scale": "sentiment = clamp(Mean_Tone / 10, -1, 1)",
        "rows_skipped": skipped,
        "rows_kept": len(rows_out),
    }

    dataset = {"meta": meta, "countries": countries, "links": rows_out}

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(dataset, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"[OK] 写入 {OUT_PATH}")
    print(f"     国家/地区节点: {len(countries)}，连线: {len(rows_out)}，跳过行: {skipped}")


if __name__ == "__main__":
    main()
