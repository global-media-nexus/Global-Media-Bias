# Global Media Flow

基于 GKG 聚合 CSV 的跨国媒体报道情绪流向可视化项目。  
前端使用 `Vite + MapLibre GL`，数据转换使用 Python 脚本。

## 环境要求

- Node.js >= 18
- npm
- Python 3.10+（仅标准库）

## 快速启动

```powershell
cd "D:\Global Media Flow\web"
npm install
npm run dev
```

启动后打开终端显示地址（默认 `http://localhost:5173`）。

## 数据准备（最小必要）

1. 在项目根目录放置一个或多个按月 CSV（例如 `GKG_2026_01_*.csv`、`GKG_2026_02_*.csv`）。
2. CSV 必需列：
   - `Source_country`
   - `Target_country`
   - `Mean_Tone`
   - `Count`
3. 国家码使用 ISO3（ISO 3166-1 alpha-3）。

说明：`build_gkg_viz_dataset.py` 会在根目录查找并合并全部 `*.csv`，生成 `web/public/data/viz_dataset.json`。  
按月文件模式下，记录年月使用文件名中的 `YYYY_MM`；文件名无法解析该模式的文件会被跳过。  
页面时间筛选只显示实际提供的月份，不提供 `All periods` 汇总选项，默认显示最早月份。

## 运行后应看到

- 地图正常加载
- 默认国家：`USA, CHN, RUS, FRA, GBR`
- 悬停线条时：线与箭头同步高亮，其他线与箭头同步弱化
- 弹窗显示来源国、目标国、`Mean Tone`、`Volume`

## 常用命令

```powershell
cd "D:\Global Media Flow\web"
npm run dev
npm run sync-data
npm run build
npm run preview
```

## 常见问题

- `python` 命令不可用：先安装 Python 并加入 PATH，再执行 `python build_gkg_viz_dataset.py` 测试。
- CSV 识别失败：检查根目录是否存在 `*.csv`，以及列名是否完整。
- 地图空白：通常是网络拦截底图资源（如 `basemaps.cartocdn.com`）。

## 关键文件

```text
D:\Global Media Flow\
├── build_gkg_viz_dataset.py
├── gkg_iso3_centroids.json
├── *.csv
└── web/
    ├── src/main.js
    ├── src/style.css
    ├── scripts/sync-data.mjs
    └── public/data/viz_dataset.json
```
