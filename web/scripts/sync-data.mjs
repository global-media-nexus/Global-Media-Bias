/**
 * 1) 运行 Python 从 GKG CSV 生成 viz_dataset.json
 * 2) 将 D:/test/data 下的 viz_dataset.json 复制到 public/data
 */
import { copyFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..', '..');
const srcDir = join(root, 'data');
const destDir = join(__dirname, '..', 'public', 'data');
const buildScript = join(root, 'build_gkg_viz_dataset.py');

function runPythonBuild() {
  const attempts =
    process.platform === 'win32'
      ? [
          ['py', ['-u', buildScript]],
          ['python', ['-u', buildScript]],
        ]
      : [
          ['python3', ['-u', buildScript]],
          ['python', ['-u', buildScript]],
        ];
  let lastErr = '';
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, {
      cwd: root,
      encoding: 'utf-8',
      shell: false,
    });
    if (r.error) {
      lastErr = String(r.error.message || r.error);
      continue;
    }
    if (r.status === 0) {
      if (r.stdout) process.stdout.write(r.stdout);
      return;
    }
    lastErr = r.stderr || r.stdout || `exit ${r.status}`;
  }
  throw new Error(
    `无法运行 build_gkg_viz_dataset.py（${lastErr}）。请在 D:\\test 下安装 Python 并保证 GKG CSV 存在。`,
  );
}

const required = 'viz_dataset.json';
const reqSrc = join(srcDir, required);
const destJson = join(destDir, required);
const isCI = process.env.CI === 'true';

if (isCI && existsSync(destJson)) {
  console.log('[sync-data] CI 环境下 viz_dataset.json 已存在，跳过生成');
} else {
  if (existsSync(buildScript)) {
    runPythonBuild();
  } else {
    console.warn('[sync-data] 未找到 build_gkg_viz_dataset.py，跳过生成');
  }
  await mkdir(destDir, { recursive: true });
  if (!existsSync(reqSrc)) {
    throw new Error(`缺少 ${reqSrc}，请检查 CSV 路径与 gkg_iso3_centroids.json`);
  }
  await copyFile(reqSrc, destJson);
  console.log('[sync-data] viz_dataset.json →', destDir);
}
